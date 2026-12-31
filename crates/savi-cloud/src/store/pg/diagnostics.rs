use super::PgStore;

impl PgStore {
    /// Measure the link to this database: fixed per-query cost, and row
    /// throughput on the table the Level-2 fold actually reads.
    ///
    /// Not a toy. Every cold Level-2 read transfers the user's whole
    /// encounter history, so this link's throughput — not the query plan,
    /// and not the fold — is what decides whether a cold read completes at
    /// all. A laptop on a bad path to the Supabase pooler has been measured
    /// at ~9 KB/s, which turns a 4.5 MB history into a seven-minute
    /// transfer.
    ///
    /// Returns `(fixed_query_cost, rows_fetched, fetch_duration)`.
    pub async fn measure_link(
        &self,
        sample_rows: i64,
    ) -> anyhow::Result<(std::time::Duration, usize, std::time::Duration)> {
        use std::time::Instant;
        // Fixed cost: a trivial query, so the number is round-trip + the
        // per-operation DEALLOCATE ALL, with no payload.
        let mut fixed = std::time::Duration::MAX;
        for _ in 0..3 {
            self.deallocate_all().await?;
            let t = Instant::now();
            sqlx::query_scalar::<_, i32>("SELECT 1")
                .fetch_one(&self.pool)
                .await?;
            // best of three — worst is noise
            fixed = fixed.min(t.elapsed());
        }

        self.deallocate_all().await?;
        let t = Instant::now();
        let rows = sqlx::query(
            "SELECT id, lang, surface, reading, pos, source, \
         encounter_context, gloss,
                hover_dwell_ms, occurred_at_ms, created_at_ms
         FROM token_encounters ORDER BY seq DESC LIMIT $1",
        )
        .bind(sample_rows)
        .fetch_all(&self.pool)
        .await?;
        Ok((fixed, rows.len(), t.elapsed()))
    }

    /// Server-side cost of the delta read's four queries, against the
    /// largest user in the database, with the wall-clock round trip beside
    /// it.
    ///
    /// Diagnostic only — it asserts nothing. The point is the SUBTRACTION:
    /// a query whose `EXPLAIN ANALYZE` execution time is 8ms but whose
    /// round trip is 5s is a wire problem; one where the two match is a
    /// plan problem. The two want opposite fixes, and this project has
    /// twice spent real time guessing which it had.
    ///
    /// `seq > (max - 40)` approximates the delta a warm read actually
    /// issues — a handful of new rows out of tens of thousands, which is
    /// the shape where a plan that satisfies `ORDER BY occurred_at_ms` from
    /// the wrong index stops being free.
    pub async fn explain_delta_read(&self) -> anyhow::Result<String> {
        use std::fmt::Write as _;
        use std::time::Instant;

        self.deallocate_all().await?;
        // The largest user: a plan that is fine on five rows is exactly the
        // plan that falls over on forty thousand.
        let Some((user_id, rows)): Option<(String, i64)> = sqlx::query_as(
            "SELECT user_id, COUNT(*) AS n FROM token_encounters
         GROUP BY user_id ORDER BY n DESC LIMIT 1",
        )
        .persistent(false)
        .fetch_optional(&self.pool)
        .await?
        else {
            return Ok("  no encounters in this database\n".into());
        };
        let lang: String = sqlx::query_scalar(
            "SELECT lang FROM token_encounters WHERE user_id = $1
         GROUP BY lang ORDER BY COUNT(*) DESC LIMIT 1",
        )
        .bind(&user_id)
        .persistent(false)
        .fetch_one(&self.pool)
        .await?;
        let max_seq: i64 = sqlx::query_scalar(
            "SELECT COALESCE(MAX(seq), 0) FROM token_encounters WHERE user_id \
         = \
             $1 AND lang = $2",
        )
        .bind(&user_id)
        .bind(&lang)
        .persistent(false)
        .fetch_one(&self.pool)
        .await?;
        let after = max_seq - 40;

        let mut out = String::new();
        let _ =
            writeln!(out, "  ── delta read plans ──────────────────────────");
        let _ = writeln!(
            out,
            "  user …{} / {lang} / {rows} encounters",
            &user_id[user_id.len().saturating_sub(6)..]
        );
        let _ = writeln!(out, "  simulating a delta from seq > {after}\n");

        let probes: [(&str, &str); 4] = [
        (
            "encounters since seq",
            "SELECT id, lang, surface, reading, pos, source, \
             encounter_context, gloss, hover_dwell_ms, occurred_at_ms, \
             created_at_ms, seq
             FROM token_encounters WHERE user_id = $1 AND lang = $2 AND \
              seq > $3 ORDER BY occurred_at_ms ASC",
        ),
        (
            "actions since seq",
            "SELECT id, kind, lang, lemma, pos, source, interval_days, \
             occurred_at_ms, created_at_ms, seq
             FROM learning_actions WHERE user_id = $1 AND lang = $2 AND \
              seq > $3 ORDER BY occurred_at_ms ASC",
        ),
        (
            "reviews since seq",
            "SELECT id, lang, lemma, sense_key, gloss, direction, rating, \
             selection, occurred_at_ms, created_at_ms, seq
             FROM review_events WHERE user_id = $1 AND lang = $2 AND seq > \
              $3 ORDER BY occurred_at_ms ASC",
        ),
        (
            "three-table COUNT(*)",
            // `$3 * 0` only so this shares the three-bind shape of the
            // others — the count has no seq predicate of its own.
            "SELECT (SELECT COUNT(*) FROM token_encounters WHERE user_id = \
             $1 AND lang = $2)
                  + (SELECT COUNT(*) FROM learning_actions  WHERE user_id \
                   = $1 AND lang = $2)
                  + (SELECT COUNT(*) FROM review_events     WHERE user_id \
                   = $1 AND lang = $2)
               + ($3 * 0)",
        ),
    ];

        for (label, sql) in probes {
            let trip = Instant::now();
            let plan: Vec<String> = sqlx::query_scalar(&format!(
                "EXPLAIN (ANALYZE, BUFFERS) {sql}"
            ))
            .bind(&user_id)
            .bind(&lang)
            .bind(after)
            .persistent(false)
            .fetch_all(&self.pool)
            .await?;
            let trip = trip.elapsed();
            let server: f64 = plan
                .iter()
                .find_map(|l| l.trim().strip_prefix("Execution Time:"))
                .and_then(|l| l.trim().strip_suffix(" ms"))
                .and_then(|l| l.parse().ok())
                .unwrap_or(f64::NAN);
            let _ = writeln!(
                out,
                "  {label}\n    round trip {trip:?}, server {server:.1} ms  → \
                 wire {:.0} ms",
                trip.as_secs_f64() * 1000.0 - server
            );
            // The scan line is the one that says whether an index was used.
            for line in plan.iter().filter(|l| {
                let t = l.trim_start();
                t.starts_with("->")
                    || t.starts_with("Index")
                    || t.starts_with("Seq")
                    || t.starts_with("Bitmap")
                    || t.starts_with("Sort")
            }) {
                let _ = writeln!(out, "      {}", line.trim());
            }
        }
        let _ =
            writeln!(out, "  ─────────────────────────────────────────────");
        Ok(out)
    }

    /// Delete one user's event log and materialised projection.
    ///
    /// Exists for the live e2e suite, which writes to a REAL database and
    /// must not accumulate rows across runs. Deliberately NOT on the
    /// `Store` trait: the event log is append-only by product design, and
    /// a delete belongs to operations, not to the projection path.
    ///
    /// **Scope is exactly what the e2e tests create** — the three event
    /// streams, engagement sessions, and the lemma_state family. This is
    /// NOT account deletion: settings, drive tokens, API keys and show
    /// simulations are untouched, and calling it that would be a lie a
    /// future reader might rely on.
    ///
    /// Matches `user_id` by EQUALITY, never a prefix or `LIKE` pattern —
    /// a wildcard here could reach a real account whose id merely starts
    /// the same way. The caller passes the exact id it generated.
    pub async fn purge_user_events_and_projection(
        &self,
        user_id: &str,
    ) -> anyhow::Result<()> {
        self.deallocate_all().await?;
        let mut tx = self.pool.begin().await?;
        for table in [
            "token_encounters",
            "word_history_forms",
            "word_history_clears",
            "word_history_checks",
            "learning_actions",
            "review_events",
            "engagement_sessions",
            "lemma_state",
            "lemma_sense_state",
            "lemma_form",
            "lemma_exposure_day",
            "lemma_review_day",
            "lemma_scene_lapse",
            "lemma_state_cursor",
        ] {
            sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1"))
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }
}
