use super::{
    deck_over, latest_instant, now_ms, persist, projections, review, savi_info,
    savi_notice, ApiError, AppState, Arc, HashMap, TokenEncounter,
    PERSIST_DELTA_ROWS,
};

/// The expensive half of [`projections`], run on its own task so no caller's
/// lifetime can cancel it. Single-flighted: whoever arrives second waits on the
/// build lock and then finds the winner's fold already published.
pub(super) async fn build_projections(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<Arc<crate::deck_cache::Projections>, ApiError> {
    // SINGLE-FLIGHT. The Words tab fires several requests at once and each one
    // missed the cache independently — two concurrent 209-second folds of the
    // same 41,608 events, then two persists corrupting each other. Whoever
    // arrives second waits here and, below, finds the winner's fold already
    // published.
    let build_lock = state.deck_cache.builder_lock(user, lang);
    let _building = build_lock.lock().await;

    // Double-check: the wait may have been exactly long enough for the winner
    // to publish, in which case there is nothing left to do.
    let now = now_ms();
    if let Some(cached) = state.deck_cache.get(user, lang, now) {
        return Ok(cached);
    }

    // How a read was served, and what it cost. Answers "why did the Words tab
    // take 15 seconds?" by looking instead of guessing — the same reason the
    // gloss path explains itself. One line per non-memory read, so a normal
    // browsing session is quiet.
    //
    // TWO clocks, and the difference matters. `started` is the whole read;
    // `stage` is reset after each stage that logs, so every line reports the
    // work that line is about. Sharing one clock is how the restore's cost got
    // attributed to the delta: on a cold instance the restore takes ~10-12s and
    // the delta that follows it takes 1.5-1.8s, but both printed
    // `started.elapsed()`, so the delta line read "11.9s". That gap was then
    // blamed on the analyzer's 497k-line lemmatization table being built on
    // first use — which `cargo run --release -p savi-core --example
    // table_build` measures at ~96ms, two orders of magnitude out. A
    // misattributed measurement is worse than no measurement: it is a
    // confident wrong answer, and it queued a build-time precompute that would
    // have bought a tenth of a second.
    let started = std::time::Instant::now();
    let mut stage = started;
    let mut rebuild_reason = "no_valid_snapshot";

    // Cold start: memory is empty (a Cloud Run start, deploy, or scale-to-zero)
    // but the fold may be on disk. Restoring it turns a full history replay
    // into a row read — and it lands in the SAME cache slot, so the delta path
    // below then brings it up to date exactly as if it had been folded here.
    //
    // A restore failure is never fatal: this is a cache, so we fall through to
    // folding from the log, which is always correct.
    if state.deck_cache.get_stale(user, lang).is_none() {
        let restored = state
            .store
            .lemma_state_load(
                user,
                lang,
                crate::lemma_state::PROJECTION_VERSION,
            )
            .await;
        if restored.is_err() {
            rebuild_reason = "restore_failed";
        }
        if let Ok(Some(saved)) = restored {
            let restored = saved.rows.len();
            let (deck, aggs) = crate::lemma_state::assemble(saved.rows);
            savi_info!(
                "savi: projections {lang} — restored {restored} lemmas from \
                     lemma_state ({:?})",
                stage.elapsed()
            );
            stage = std::time::Instant::now();
            state.deck_cache.put(
                user,
                lang,
                deck,
                aggs,
                saved.folded_through_seq,
                saved.folded_rows,
                saved.max_occurred_at_ms,
                now,
            );
            state.deck_cache.mark_dirty(user, lang);
        }
    }

    // Delta path: bring the existing fold up to date instead of replaying the
    // whole history. Two guards decide whether that is SAFE, and either one
    // failing falls through to a full re-fold rather than serving a deck that
    // disagrees with the log.
    if let Some(stale) = state.deck_cache.get_stale(user, lang) {
        // Ask the cheap question first: has anything changed AT ALL?
        //
        // This is the warm read, and it is by far the commonest one — the TTL
        // lapses far more often than the log moves. Answering it used to mean
        // calling `streams_since`, which fetches every new event and runs a
        // three-table `COUNT(*)`: five sequential round trips (a `DEALLOCATE
        // ALL`, three selects, a count) to establish that nothing had happened.
        // On a 299ms-RTT link that measured ~1.9s of pure latency moving zero
        // rows, on every Words tab load past the 60-second TTL.
        //
        // A probe failure is NEVER fatal — fall through to the delta path,
        // which is always correct, just slower.
        if let Ok((max_seq, total_rows)) =
            state.store.event_watermark(user, lang).await
        {
            // `total_rows` is the load-bearing half: the log is append-only, so
            // an unchanged count means nothing was added. `max_seq` is checked
            // too because it is free here, and `None` (no events in this
            // language at all) must not be compared against a watermark that
            // was never set.
            let seq_unchanged = match max_seq {
                Some(seq) => seq == stale.folded_through_seq,
                None => true,
            };
            if total_rows == stale.folded_rows && seq_unchanged {
                savi_info!(
                    "savi: projections {lang} — unchanged at {total_rows} \
                     events \
                     ({:?}, {:?} total)",
                    stage.elapsed(),
                    started.elapsed()
                );
                return Ok(state.deck_cache.put(
                    user,
                    lang,
                    stale.deck.clone(),
                    stale.aggs.clone(),
                    stale.folded_through_seq,
                    stale.folded_rows,
                    stale.max_occurred_at_ms,
                    now,
                ));
            }
        }

        let delta = state
            .store
            .streams_since(user, lang, stale.folded_through_seq)
            .await?;
        let (encs, acts, revs) = &delta.streams;
        let new_rows = (encs.len() + acts.len() + revs.len()) as i64;

        // Guard 1 — completeness. `seq` is assigned at INSERT time, so a
        // lower-seq transaction can commit after a higher one and never appear
        // above the watermark again. Counting rows catches that (and any other
        // skip) regardless of cause.
        let complete = stale.folded_rows + new_rows == delta.total_rows;

        // Guard 2 — ordering. `Deck::fold_more` is a replay and FSRS is
        // path-dependent, so a backdated event must be re-played in its true
        // position. An Anki seed import or an offline device catching up
        // produces exactly that.
        //
        // ACTIONS are checked too, since SV-26's bucket-entry instants. The
        // vocab accumulators used to be pure max/min/count/set — order-free by
        // construction, which is why actions were exempt — but
        // `bucket_since_ms` records a TRANSITION, and a backdated
        // `marked_known` replayed last would date the word's arrival in Known
        // to the wrong instant and misreport every gains window after it.
        let in_order = encs
            .iter()
            .all(|e| e.occurred_at_ms >= stale.max_occurred_at_ms)
            && revs
                .iter()
                .all(|r| r.occurred_at_ms >= stale.max_occurred_at_ms)
            && acts
                .iter()
                .all(|a| a.occurred_at_ms >= stale.max_occurred_at_ms);

        if !complete {
            rebuild_reason = "event_count_mismatch";
        } else if !in_order {
            rebuild_reason = "out_of_order_event";
        }
        if complete && in_order {
            if new_rows == 0 {
                savi_info!(
                    "savi: projections {lang} — delta: no new events ({:?}, \
                         {:?} total)",
                    stage.elapsed(),
                    started.elapsed()
                );
                // Nothing new — just re-stamp so the TTL recheck backs off.
                return Ok(state.deck_cache.put(
                    user,
                    lang,
                    stale.deck.clone(),
                    stale.aggs.clone(),
                    stale.folded_through_seq,
                    stale.folded_rows,
                    stale.max_occurred_at_ms,
                    now,
                ));
            }
            let mut deck = stale.deck.clone();
            let mut aggs = stale.aggs.clone();
            let max_at =
                latest_instant(encs, acts, revs).max(stale.max_occurred_at_ms);
            match state.analyzers.get(lang) {
                Some(analyzer) => {
                    let lemmatize = |e: &TokenEncounter| {
                        analyzer
                            .reportable_lemmas(&e.surface)
                            .into_iter()
                            .next()
                            .map(|t| t.lemma)
                    };
                    deck.fold_more(
                        lang,
                        encs,
                        revs,
                        review::DepthWeights::default(),
                        &lemmatize,
                    );
                    savi_core::vocab::aggregate_into(
                        &mut aggs, lang, encs, acts, &lemmatize,
                    );
                }
                None => {
                    deck.fold_more(
                        lang,
                        encs,
                        revs,
                        review::DepthWeights::default(),
                        |_| None,
                    );
                    savi_core::vocab::aggregate_into(
                        &mut aggs,
                        lang,
                        encs,
                        acts,
                        |_| None,
                    );
                }
            }
            savi_info!(
                "savi: projections {lang} — delta: {new_rows} new events \
                 ({:?}, \
                     {:?} total)",
                stage.elapsed(),
                started.elapsed()
            );
            let projections = state.deck_cache.put(
                user,
                lang,
                deck,
                aggs,
                delta.max_seq,
                delta.total_rows,
                max_at,
                now,
            );
            // A delta THIS large means the durable cursor is far behind — and
            // left alone it stays behind: this branch succeeding is exactly
            // what keeps the full fold (and with it the persist) from ever
            // running again. Measured in production (SV-49): one cursor stuck
            // at 500 folded rows re-fetched a 40,271-row "delta" (~8 MB) on
            // every cold start, ~10×/day, indefinitely. Persisting here is a
            // write — free on the egress meter — and caps what any future
            // cold start can be asked to re-fetch at the threshold.
            if new_rows >= PERSIST_DELTA_ROWS {
                let (bg_state, bg_user, bg_lang, bg_proj) = (
                    state.clone(),
                    user.to_string(),
                    lang.to_string(),
                    projections.clone(),
                );
                tokio::spawn(async move {
                    persist(&bg_state, &bg_user, &bg_lang, &bg_proj).await;
                });
            }
            return Ok(projections);
        }
    }

    // Full fold: no cached deck, or a guard rejected the delta.
    state.deck_cache.note_full_fold(user, lang);
    // ONE fetch. `streams_since(i64::MIN)` IS the whole history, and it also
    // returns the watermark and row count — which an earlier version refetched
    // the entire log a second time to obtain, doubling the slowest thing a cold
    // read does and hanging the Words tab on a large log.
    let all = state.store.streams_since(user, lang, i64::MIN).await?;
    let (encs, acts, revs) = &all.streams;
    let deck = deck_over(state, lang, encs, revs);
    let mut aggs = HashMap::new();
    match state.analyzers.get(lang) {
        Some(analyzer) => {
            savi_core::vocab::aggregate_into(&mut aggs, lang, encs, acts, |e| {
                analyzer
                    .reportable_lemmas(&e.surface)
                    .into_iter()
                    .next()
                    .map(|t| t.lemma)
            })
        }
        None => savi_core::vocab::aggregate_into(
            &mut aggs,
            lang,
            encs,
            acts,
            |_| None,
        ),
    }
    // The store's own count, not the fetched lengths — it is what the delta
    // path's completeness guard compares against, so they must agree.
    let rows = all.total_rows;
    let max_at = latest_instant(encs, acts, revs);
    savi_notice!(
        "savi: projections {lang} — FULL FOLD of {rows} events ({:?}) — \
         reason={rebuild_reason}",
        started.elapsed()
    );
    let projections = state.deck_cache.put(
        user,
        lang,
        deck,
        aggs,
        all.max_seq,
        rows,
        max_at,
        now,
    );
    // Written in the BACKGROUND, never in the request path. Persisting a real
    // deck is tens of thousands of rows across five tables, and awaiting that
    // made every cold read wait for the whole write to Supabase before
    // answering — the Words tab hung for minutes.
    //
    // Fire-and-forget is safe precisely because this is a cache: the reader
    // already has its answer from memory, and if the write is lost the next
    // cold start just folds from the log again.
    let (bg_state, bg_user, bg_lang, bg_proj) = (
        state.clone(),
        user.to_string(),
        lang.to_string(),
        projections.clone(),
    );
    tokio::spawn(async move {
        persist(&bg_state, &bg_user, &bg_lang, &bg_proj).await;
    });
    Ok(projections)
}
