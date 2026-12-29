use super::*;

pub(super) async fn ingest(
    store: &InMemoryStore,
    user_id: &str,
    batch: EventBatch,
) -> anyhow::Result<PushResponse> {
    let mut inner = store.inner.lock().unwrap();
    let mut stored = 0;
    let mut changed_knowledge = false;
    for e in batch.encounters {
        if inner.seen.insert(e.id.clone()) {
            inner.seq += 1;
            let seq = inner.seq;
            inner.encounters.push((user_id.to_string(), seq, e));
            stored += 1;
        }
    }
    for a in batch.actions {
        if inner.seen.insert(a.id.clone()) {
            changed_knowledge |= is_word_correction(&a);
            inner.seq += 1;
            let seq = inner.seq;
            inner.actions.push((user_id.to_string(), seq, a));
            stored += 1;
        }
    }
    for mut s in batch.sessions {
        // Same clamp-don't-reject contract as PgStore: a row with no
        // usable credit is counted as stored so the client acks it,
        // but nothing is kept.
        let usable = s.sanitize(now_ms());
        if inner.seen.insert(s.id.clone()) {
            stored += 1;
            if usable {
                inner.seq += 1;
                let seq = inner.seq;
                inner.sessions.push((user_id.to_string(), seq, s));
            }
        }
    }
    for r in batch.reviews {
        if inner.seen.insert(r.id.clone()) {
            inner.seq += 1;
            let seq = inner.seq;
            inner.reviews.push((user_id.to_string(), seq, r));
            stored += 1;
        }
    }
    if changed_knowledge {
        *inner.review_revisions.entry(user_id.into()).or_default() += 1;
    }
    Ok(PushResponse {
        stored,
        max_seq: inner.seq,
    })
}

pub(super) async fn sessions(
    store: &InMemoryStore,
    user_id: &str,
    lang: Option<&str>,
    from_ms: i64,
    to_ms: i64,
) -> anyhow::Result<Vec<EngagementSession>> {
    let out = store.sessions_scan(user_id, lang, from_ms, to_ms);
    store.count_served(out.len());
    Ok(out)
}

pub(super) async fn sessions_rolled_up(
    store: &InMemoryStore,
    user_id: &str,
    lang: Option<&str>,
    from_ms: i64,
    to_ms: i64,
    bucket_ms: i64,
) -> anyhow::Result<Vec<EngagementSession>> {
    // No transfer to save in memory — grouping here anyway so both
    // backends return the same shape and the tests exercise the real path.
    // Served-rows are charged for the GROUPS, matching what Postgres
    // returns over the wire.
    let raw = store.sessions_scan(user_id, lang, from_ms, to_ms);
    let rolled = roll_up_sessions(&raw, bucket_ms);
    store.count_served(rolled.len());
    Ok(rolled)
}

pub(super) async fn sessions_rolled_up_by_source_prefix(
    store: &InMemoryStore,
    user_id: &str,
    lang: Option<&str>,
    from_ms: i64,
    to_ms: i64,
    bucket_ms: i64,
    source_prefix: &str,
) -> anyhow::Result<Vec<EngagementSession>> {
    // Same rule as the trait default; overridden only so the counter
    // charges the FILTERED groups — the number Postgres would transfer.
    let raw: Vec<EngagementSession> = store
        .sessions_scan(user_id, lang, from_ms, to_ms)
        .into_iter()
        .filter(|s| source_has_prefix(s, source_prefix))
        .collect();
    let rolled = roll_up_sessions(&raw, bucket_ms);
    store.count_served(rolled.len());
    Ok(rolled)
}

pub(super) async fn deliberate_ambient_sessions(
    store: &InMemoryStore,
    user_id: &str,
    lang: Option<&str>,
    from_ms: i64,
    to_ms: i64,
    bundles: &[String],
) -> anyhow::Result<Vec<EngagementSession>> {
    // Same rule as the trait default; overridden only so the counter
    // charges the FILTERED rows — the number Postgres would transfer.
    let out: Vec<EngagementSession> = store
        .sessions_scan(user_id, lang, from_ms, to_ms)
        .into_iter()
        .filter(|s| session_is_deliberate_ambient(s, bundles))
        .collect();
    store.count_served(out.len());
    Ok(out)
}

pub(super) async fn lemma_state_load(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
    projection_version: i32,
) -> anyhow::Result<Option<PersistedProjection>> {
    let inner = store.inner.lock().unwrap();
    let Some(saved) = inner
        .lemma_state
        .get(&(user_id.to_string(), lang.to_string()))
    else {
        return Ok(None);
    };
    if saved.version != projection_version {
        return Ok(None); // a fold input changed meaning — re-fold
    }
    Ok(Some(PersistedProjection {
        rows: saved.rows.clone(),
        folded_through_seq: saved.folded_through_seq,
        folded_rows: saved.folded_rows,
        max_occurred_at_ms: saved.max_occurred_at_ms,
    }))
}

pub(super) async fn lemma_state_save(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
    projection: &PersistedProjection,
    projection_version: i32,
) -> anyhow::Result<SnapshotSave> {
    let mut inner = store.inner.lock().unwrap();
    if let Some(old) = inner
        .lemma_state
        .get(&(user_id.to_string(), lang.to_string()))
    {
        if !snapshot_can_replace(
            projection,
            projection_version,
            old.version,
            old.folded_rows,
            old.folded_through_seq,
            old.max_occurred_at_ms,
        ) {
            return Ok(SnapshotSave::Superseded);
        }
    }
    inner.lemma_state.insert(
        (user_id.to_string(), lang.to_string()),
        SavedProjection {
            rows: projection.rows.clone(),
            folded_through_seq: projection.folded_through_seq,
            folded_rows: projection.folded_rows,
            max_occurred_at_ms: projection.max_occurred_at_ms,
            version: projection_version,
        },
    );
    Ok(SnapshotSave::Saved)
}

pub(super) async fn word_history(
    store: &InMemoryStore,
    user: &str,
    lang: &str,
    term: &str,
) -> anyhow::Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)> {
    let inner = store.inner.lock().unwrap();
    let mut encounters = inner
        .encounters
        .iter()
        .filter(|(u, _, e)| u == user && e.lang == lang)
        .map(|(_, _, e)| e)
        .collect::<Vec<_>>();
    let mut ratings = inner
        .reviews
        .iter()
        .filter(|(u, _, r)| u == user && r.lang == lang && r.lemma == term)
        .map(|(_, _, r)| r)
        .collect::<Vec<_>>();
    encounters.sort_by(|a, b| {
        (b.occurred_at_ms, &b.id).cmp(&(a.occurred_at_ms, &a.id))
    });
    ratings.sort_by(|a, b| {
        (b.occurred_at_ms, &b.id).cmp(&(a.occurred_at_ms, &a.id))
    });
    Ok((
        {
            let (mut exact, mut related) = (0, 0);
            encounters
                .into_iter()
                .filter(|e| {
                    if e.surface == term {
                        exact += 1;
                        exact <= 100
                    } else {
                        related += 1;
                        related <= 500
                    }
                })
                .cloned()
                .collect()
        },
        ratings.into_iter().take(100).cloned().collect(),
    ))
}

pub(super) async fn streams(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
) -> anyhow::Result<Streams> {
    let inner = store.inner.lock().unwrap();
    let encs = inner
        .encounters
        .iter()
        .filter(|(u, _, e)| u == user_id && e.lang == lang)
        .map(|(_, _, e)| e.clone())
        .collect();
    let acts = inner
        .actions
        .iter()
        .filter(|(u, _, a)| u == user_id && a.lang == lang)
        .map(|(_, _, a)| a.clone())
        .collect();
    let revs = inner
        .reviews
        .iter()
        .filter(|(u, _, r)| u == user_id && r.lang == lang)
        .map(|(_, _, r)| r.clone())
        .collect();
    Ok((encs, acts, revs))
}

pub(super) async fn streams_since(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
    after_seq: i64,
) -> anyhow::Result<StreamDelta> {
    if store
        .panic_on_streams
        .load(std::sync::atomic::Ordering::Relaxed)
    {
        panic!("streams_since: test-induced panic");
    }
    let delay = store
        .stream_delay_ms
        .load(std::sync::atomic::Ordering::Relaxed);
    if delay > 0 {
        tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
    }
    store
        .streams_since_calls
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let inner = store.inner.lock().unwrap();
    let mut max_seq = after_seq;
    let mut total_rows = 0i64;
    let mut encs = Vec::new();
    for (u, seq, e) in inner.encounters.iter() {
        if u != user_id || e.lang != lang {
            continue;
        }
        total_rows += 1;
        if *seq > after_seq {
            max_seq = max_seq.max(*seq);
            encs.push(e.clone());
        }
    }
    let mut acts = Vec::new();
    for (u, seq, a) in inner.actions.iter() {
        if u != user_id || a.lang != lang {
            continue;
        }
        total_rows += 1;
        if *seq > after_seq {
            max_seq = max_seq.max(*seq);
            acts.push(a.clone());
        }
    }
    let mut revs = Vec::new();
    for (u, seq, r) in inner.reviews.iter() {
        if u != user_id || r.lang != lang {
            continue;
        }
        total_rows += 1;
        if *seq > after_seq {
            max_seq = max_seq.max(*seq);
            revs.push(r.clone());
        }
    }
    Ok(StreamDelta {
        streams: (encs, acts, revs),
        max_seq,
        total_rows,
    })
}

pub(super) async fn event_watermark(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
) -> anyhow::Result<(Option<i64>, i64)> {
    let inner = store.inner.lock().unwrap();
    let mut max_seq: Option<i64> = None;
    let mut total_rows = 0i64;
    let mut note = |seq: i64| {
        total_rows += 1;
        max_seq = Some(max_seq.map_or(seq, |m: i64| m.max(seq)));
    };
    for (u, seq, e) in inner.encounters.iter() {
        if u == user_id && e.lang == lang {
            note(*seq);
        }
    }
    for (u, seq, a) in inner.actions.iter() {
        if u == user_id && a.lang == lang {
            note(*seq);
        }
    }
    for (u, seq, r) in inner.reviews.iter() {
        if u == user_id && r.lang == lang {
            note(*seq);
        }
    }
    Ok((max_seq, total_rows))
}

pub(super) async fn reviewed_lemmas_since(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
    since_ms: i64,
) -> anyhow::Result<Vec<String>> {
    let inner = store.inner.lock().unwrap();
    let distinct: std::collections::BTreeSet<String> = inner
        .reviews
        .iter()
        .filter(|(u, _, r)| {
            u == user_id && r.lang == lang && r.occurred_at_ms >= since_ms
        })
        .map(|(_, _, r)| r.lemma.clone())
        .collect();
    Ok(distinct.into_iter().collect())
}

pub(super) async fn scene_practice_surfaces_since(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
    since_ms: i64,
) -> anyhow::Result<Vec<String>> {
    let inner = store.inner.lock().unwrap();
    let distinct: std::collections::BTreeSet<String> = inner
        .encounters
        .iter()
        .filter(|(u, _, e)| {
            u == user_id
                && e.lang == lang
                && e.occurred_at_ms >= since_ms
                && e.source.as_deref().is_some_and(is_scene_production)
        })
        .map(|(_, _, e)| e.surface.clone())
        .collect();
    Ok(distinct.into_iter().collect())
}
