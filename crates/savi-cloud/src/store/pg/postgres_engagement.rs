use super::*;

pub(in crate::store) async fn reader_counts(
    store: &PgStore,
    user_id: &str,
    from_ms: i64,
    to_ms: i64,
) -> anyhow::Result<Vec<(i64, i64)>> {
    store.deallocate_all().await?;
    // Each encounter ID is unique on ingest. Repeated exposures on
    // separate passages count, even when they have the same surface.
    Ok(sqlx::query_as::<_, (i64, i64)>(
        "SELECT occurred_at_ms / $4::bigint * $4::bigint, COUNT(*)
         FROM token_encounters
         WHERE user_id = $1 AND lang = 'ja' AND source = 'reader:read'
           AND occurred_at_ms >= $2 AND occurred_at_ms < $3
         GROUP BY 1 ORDER BY 1",
    )
    .bind(user_id)
    .bind(from_ms)
    .bind(to_ms)
    .bind(savi_core::engagement::DEFAULT_BUCKET_MS)
    .fetch_all(&store.pool)
    .await?)
}

pub(in crate::store) async fn sessions(
    store: &PgStore,
    user_id: &str,
    lang: Option<&str>,
    from_ms: i64,
    to_ms: i64,
) -> anyhow::Result<Vec<EngagementSession>> {
    store.deallocate_all().await?;
    let rows = sqlx::query(
        "SELECT id, kind, lang, source, engaged_ms, started_at_ms, \
         ended_at_ms, tz_offset_min,
                speaking_ms, spoken_token_count, gloss_mode, \
                 created_at_ms
         FROM engagement_sessions
         WHERE user_id = $1
           AND started_at_ms >= $2 AND started_at_ms < $3
           AND ($4::text IS NULL OR lang = $4)
         ORDER BY started_at_ms ASC",
    )
    .bind(user_id)
    .bind(from_ms)
    .bind(to_ms)
    .bind(lang)
    .fetch_all(&store.pool)
    .await?;
    Ok(rows.iter().map(row_to_session).collect())
}

pub(in crate::store) async fn deliberate_ambient_sessions(
    store: &PgStore,
    user_id: &str,
    lang: Option<&str>,
    from_ms: i64,
    to_ms: i64,
    bundles: &[String],
) -> anyhow::Result<Vec<EngagementSession>> {
    if bundles.is_empty() {
        return Ok(Vec::new());
    }
    store.deallocate_all().await?;
    // Mirrors `is_deliberate_bundle` + the `ambient:` strip, clause
    // for clause. `starts_with(source, 'ambient:')` keeps the prefix
    // strip case-sensitive like the Rust; the two lowered
    // `starts_with` are the raw and `maccatalyst.`-unwrapped prefix
    // tests (when no wrapper is present the second collapses into the
    // first). No `kind` filter — see the trait doc: the handler's
    // bridge re-checks kind on the PARSED value, unknown-kind rows
    // degrade to ambient there, and forking that fallback into SQL is
    // how the two rules would drift apart.
    let rows = sqlx::query(
        "SELECT id, kind, lang, source, engaged_ms, started_at_ms, \
         ended_at_ms, tz_offset_min,
                speaking_ms, spoken_token_count, gloss_mode, \
                 created_at_ms
         FROM engagement_sessions
         WHERE user_id = $1
           AND started_at_ms >= $2 AND started_at_ms < $3
           AND ($4::text IS NULL OR lang = $4)
           AND source IS NOT NULL
           AND starts_with(source, 'ambient:')
           AND EXISTS (
                 SELECT 1 FROM UNNEST($5::text[]) AS d(app)
                 WHERE starts_with(lower(source), 'ambient:' || d.app)
                    OR starts_with(lower(source), \
                     'ambient:maccatalyst.' || d.app)
               )
         ORDER BY started_at_ms ASC",
    )
    .bind(user_id)
    .bind(from_ms)
    .bind(to_ms)
    .bind(lang)
    .bind(bundles)
    .fetch_all(&store.pool)
    .await?;
    Ok(rows.iter().map(row_to_session).collect())
}

pub(in crate::store) async fn sessions_rolled_up(
    store: &PgStore,
    user_id: &str,
    lang: Option<&str>,
    from_ms: i64,
    to_ms: i64,
    bucket_ms: i64,
) -> anyhow::Result<Vec<EngagementSession>> {
    store
        .rolled_up_query(user_id, lang, from_ms, to_ms, bucket_ms, None)
        .await
}

pub(in crate::store) async fn sessions_rolled_up_by_source_prefix(
    store: &PgStore,
    user_id: &str,
    lang: Option<&str>,
    from_ms: i64,
    to_ms: i64,
    bucket_ms: i64,
    source_prefix: &str,
) -> anyhow::Result<Vec<EngagementSession>> {
    // Filtered in SQL — the entire point (see the trait doc).
    store
        .rolled_up_query(
            user_id,
            lang,
            from_ms,
            to_ms,
            bucket_ms,
            Some(source_prefix),
        )
        .await
}
