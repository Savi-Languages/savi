use super::{ActivityKind, EngagementSession, PgStore, Row};

impl PgStore {
    /// The one rollup query behind both `sessions_rolled_up` and
    /// `sessions_rolled_up_by_source_prefix`; `source_prefix` is the
    /// only difference between them, so it is one statement, not two.
    pub(super) async fn rolled_up_query(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bucket_ms: i64,
        source_prefix: Option<&str>,
    ) -> anyhow::Result<Vec<EngagementSession>> {
        self.deallocate_all().await?;
        // The whole point: Postgres returns one row per
        // (bucket, kind, source) instead of every session. Folding was
        // never the cost (21ms for 200k rows) — moving them was.
        //
        // `lang` is grouped too, so a language-agnostic read still yields
        // rows whose `lang` is truthful rather than an arbitrary member's.
        let rows = sqlx::query(
            // FLOOR division, matching savi-core's `div_euclid` — SQL `/`
            // truncates toward ZERO, which for a negative instant would
            // fold the last bucket of 1969 into the first of 1970. The
            // Rust reference (`roll_up_sessions`) floors, so plain `/`
            // here made the two backends disagree on exactly the case
            // savi-core documents twice. Integer-only, so no float
            // rounding on epoch milliseconds.
            "SELECT started_at_ms - (((started_at_ms % $5) + $5) % $5) AS \
             bucket_start,
                    kind, lang, source,
                    -- ::bigint because SUM(bigint) yields NUMERIC in
                    -- Postgres (it widens to avoid overflow), and decoding
                    -- NUMERIC as i64 panics. MAX keeps its argument's type,
                    -- so ended_at_ms needs no cast.
                    SUM(engaged_ms)::bigint             AS engaged_ms,
                    MAX(ended_at_ms)                    AS ended_at_ms,
                    SUM(speaking_ms)::bigint            AS speaking_ms,
                    SUM(spoken_token_count)::bigint     AS \
                     spoken_token_count
             FROM engagement_sessions
             WHERE user_id = $1
               AND started_at_ms >= $2 AND started_at_ms < $3
               AND ($4::text IS NULL OR lang = $4)
               -- `starts_with(NULL, …)` is NULL, so a prefix never
               -- matches a source-less row — same as the Rust rule.
               AND ($6::text IS NULL OR starts_with(source, $6))
             GROUP BY bucket_start, kind, lang, source
             ORDER BY bucket_start ASC",
        )
        .bind(user_id)
        .bind(from_ms)
        .bind(to_ms)
        .bind(lang)
        .bind(bucket_ms)
        .bind(source_prefix)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows
            .iter()
            .map(|r| {
                let started_at_ms: i64 = r.get("bucket_start");
                // An unknown kind (a row written by a newer deploy)
                // degrades to the shallowest bucket rather than failing the
                // whole stats read — same rule as `row_to_session`.
                let kind_str: String = r.get("kind");
                let kind = ActivityKind::parse(&kind_str)
                    .unwrap_or(ActivityKind::Ambient);
                let mut s = EngagementSession::new(
                    kind,
                    r.get("lang"),
                    r.get::<Option<i64>, _>("engaged_ms").unwrap_or(0),
                    r.get("source"),
                );
                s.started_at_ms = started_at_ms;
                s.ended_at_ms = r
                    .get::<Option<i64>, _>("ended_at_ms")
                    .unwrap_or(started_at_ms);
                // Both-or-neither, matching `sanitize`: SUM over a group
                // where nobody measured speech is NULL, not 0, so the pair
                // stays absent rather than claiming zero WPM.
                let speaking_ms: Option<i64> = r.get("speaking_ms");
                let tokens: Option<i64> = r.get("spoken_token_count");
                if let (Some(ms), Some(t)) = (speaking_ms, tokens) {
                    s.speaking_ms = Some(ms);
                    s.spoken_token_count = Some(t);
                }
                s
            })
            .collect())
    }
}
