use super::{
    build_projections, now_ms, review, savi_info, savi_warn, ApiError,
    AppState, Arc, LearningAction, TokenEncounter,
};

/// The replay + filter shared by the three review endpoints: fold this user's
/// streams into the modified-FSRS deck (docs/learning/review-algorithm.md) and
/// build the lemma-exclusion predicate using the Spanish proper-noun heuristic.
/// The analyzer's reportable-lemma filter already drops grammar words.
/// SV-45 scoring inputs, derived from the projections the caller already holds.
///
/// The reviewer ranks by expected comprehension gained, which needs two things
/// the FSRS deck alone does not carry: what each word is WORTH to this learner,
/// and how much passive exposure it gets anyway. Both come from the vocabulary
/// aggregates that `projections` already folds beside the deck, so this costs
/// one pass and no extra query.
pub(crate) fn word_values(
    lang: &str,
    aggs: &std::collections::HashMap<String, savi_core::vocab::LemmaAgg>,
) -> savi_core::wordvalue::WordValue {
    savi_core::wordvalue::WordValue::from_aggregates(
        lang,
        aggs,
        savi_core::wordvalue::DEFAULT_PRIOR_STRENGTH,
    )
}

/// The learner's token rate — total exposures over the distinct days they have
/// any. Turns a per-word occurrence RATE into an expected COUNT over the
/// objective's horizon.
///
/// Averaged over days with activity rather than calendar days since signup: a
/// fortnight away should not read as a permanent collapse in how much the
/// learner watches, because the counterfactual it feeds ("will this word come
/// back on its own?") is about their habit, not their last two weeks.
pub(crate) fn tokens_per_day(
    aggs: &std::collections::HashMap<String, savi_core::vocab::LemmaAgg>,
) -> f64 {
    let total: u64 = aggs.values().map(|a| a.exposures).sum();
    let days: std::collections::HashSet<i64> = aggs
        .values()
        .flat_map(|a| a.exposure_days.iter().copied())
        .collect();
    (total as f64 / days.len().max(1) as f64).max(1.0)
}

pub(crate) async fn review_deck(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<Arc<crate::deck_cache::Projections>, ApiError> {
    projections(state, user, lang).await
}

/// This user+language's Level-2 projections, folded once and shared (SV-26).
///
/// Every caller used to fetch the whole history and replay it independently,
/// so opening Review then Stats folded the log four or five times — and
/// `POST /v2/gloss` would have folded it once per subtitle line. Now the fold
/// happens on a miss and is reused until an ingest invalidates it (or the
/// TTL lapses; see `deck_cache`).
///
/// Both projections are built together from ONE `streams()` fetch because the
/// callers need both and they read the same three streams.
pub(crate) async fn projections(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<Arc<crate::deck_cache::Projections>, ApiError> {
    let now = now_ms();
    if let Some(cached) = state.deck_cache.get(user, lang, now) {
        // Memory hits are SILENT, and deliberately so: `POST /v2/gloss` calls
        // this once per subtitle line, so logging them would bury everything
        // else. Silence here means the cache is doing its job — any line below
        // means a read paid for something.
        return crate::review_pipeline::projection::overlay(
            state, user, lang, cached,
        )
        .await;
    }
    // DETACHED, and that is the whole point. Everything below used to run
    // inline in the request future, so a client that gave up — the extension
    // aborts a gloss fetch at 8s — dropped the handler mid-fold and
    // `deck_cache.put` never ran. The next line restarted the same ~20s fold
    // and died the same way, so a cold cache could never be warmed and glossing
    // stayed broken until the process was restarted. `tokio::spawn` decouples
    // the WORK from the WAITER: dropping a JoinHandle detaches its task rather
    // than aborting it, so an abandoned request still leaves a published fold
    // for the next one. Same reasoning as the `persist` spawn at the bottom of
    // the fold.
    //
    // The trade this spends: a disconnecting client can no longer shed the
    // work behind its own request, since the spawned task keeps running
    // regardless of whether anyone is still waiting on it. Deliberate at this
    // scale (single-flight per key, two users) — flagged here so a heavier
    // fold added behind this seam later doesn't inherit it by accident.
    let (bg_state, bg_user, bg_lang) =
        (state.clone(), user.to_string(), lang.to_string());
    let base = tokio::spawn(async move {
        build_projections(&bg_state, &bg_user, &bg_lang).await
    })
    .await
    .map_err(|e| {
        ApiError::internal(format!("projection fold panicked: {e}"))
    })??;
    crate::review_pipeline::projection::overlay(state, user, lang, base).await
}

/// A delta of at least this many events re-persists the fold (SV-49).
///
/// Small deltas deliberately don't: during watching (a drain every ~30 s) a
/// per-delta persist would rewrite every `lemma_state` row a couple of times a
/// minute to move the cursor a few events. But "never on a delta" turned out
/// to be a trap — see the delta branch — so the threshold splits the two
/// regimes. It is also the ceiling on what a cold start re-fetches: the
/// restore's catch-up delta can lag at most this many events before the next
/// fold persists a fresh cursor. 2,000 encounter rows is ~400 kB on the wire,
/// noise beside the restore itself; the stuck cursor it replaces was 20× that
/// on every cold start.
///
/// `pub` so the integration tests exercise the real boundary instead of a
/// copied number.
pub const PERSIST_DELTA_ROWS: i64 = 2_000;

/// Write a fold to `lemma_state` so the next cold start reads rows instead of
/// replaying the log.
///
/// On a FULL fold, and on a delta of [`PERSIST_DELTA_ROWS`] or more — but not
/// on small deltas: those re-persist the whole projection for a handful of
/// changed lemmas, which during watching (a drain every ~30 s) would mean
/// rewriting every row a couple of times a minute. Cold starts are rare, and a
/// slightly-behind snapshot costs only the delta needed to catch it up — which
/// the restore path runs anyway.
///
/// Failure is logged, never propagated: this is a cache, and a read that
/// couldn't be saved is still a correct read.
pub(super) async fn persist(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
    projections: &crate::deck_cache::Projections,
) {
    let saved = crate::store::PersistedProjection {
        rows: crate::lemma_state::slice(&projections.deck, &projections.aggs),
        folded_through_seq: projections.folded_through_seq,
        folded_rows: projections.folded_rows,
        max_occurred_at_ms: projections.max_occurred_at_ms,
    };
    let rows = saved.rows.len();
    let started = std::time::Instant::now();
    match state
        .store
        .lemma_state_save(
            user,
            lang,
            &saved,
            crate::lemma_state::PROJECTION_VERSION,
        )
        .await
    {
        // Logged on SUCCESS too, not just failure: this write is what turns
        // the next cold start into a row read instead of a full fold, and it
        // had never once landed — so "did it persist?" needs an answer that
        // isn't the absence of an error.
        Ok(crate::store::SnapshotSave::Saved) => savi_info!(
            "lemma_state saved {rows} lemmas for {lang} ({:?})",
            started.elapsed()
        ),
        Ok(crate::store::SnapshotSave::Superseded) => {
            savi_info!("lemma_state publication superseded for {lang}")
        }
        Err(e) => {
            savi_warn!(
                "lemma_state save failed for {lang} (cache only, read \
                 still served): {e}"
            )
        }
    }
}

/// The latest `occurred_at_ms` across all three streams, or `i64::MIN` when
/// they are empty — the delta path's ordering floor.
pub(super) fn latest_instant(
    encs: &[TokenEncounter],
    acts: &[LearningAction],
    revs: &[review::ReviewEvent],
) -> i64 {
    encs.iter()
        .map(|e| e.occurred_at_ms)
        .chain(acts.iter().map(|a| a.occurred_at_ms))
        .chain(revs.iter().map(|r| r.occurred_at_ms))
        .max()
        .unwrap_or(i64::MIN)
}

/// The deck fold itself, over streams the caller already holds. Split out of
/// [`review_deck`] so a handler needing BOTH the deck and the vocab buckets
/// (`POST /v2/gloss`) pays for one `streams()` fetch instead of two.
pub(crate) fn deck_over(
    state: &Arc<AppState>,
    lang: &str,
    encs: &[TokenEncounter],
    revs: &[savi_core::review::ReviewEvent],
) -> review::Deck {
    match state.analyzers.get(lang) {
        Some(analyzer) => review::Deck::fold(
            lang,
            encs,
            revs,
            review::DepthWeights::default(),
            |e: &TokenEncounter| {
                analyzer
                    .reportable_lemmas(&e.surface)
                    .into_iter()
                    .next()
                    .map(|t| t.lemma)
            },
        ),
        None => review::Deck::fold(
            lang,
            encs,
            revs,
            review::DepthWeights::default(),
            |_| None,
        ),
    }
}
