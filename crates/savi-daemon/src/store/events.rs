use super::*;

impl EventStore {
    /// Engaged sessions in `[from_ms, to_ms)` by `started_at_ms`, optionally
    /// one language. Local-only: the cloud is the source of truth for stats,
    /// but the daemon runs the same projection for its offline surfaces.
    pub fn sessions_between(
        &self,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
    ) -> rusqlite::Result<Vec<EngagementSession>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, lang, source, engaged_ms, started_at_ms, \
             ended_at_ms, tz_offset_min,
                    speaking_ms, spoken_token_count, gloss_mode, created_at_ms
             FROM engagement_sessions
             WHERE started_at_ms >= ?1 AND started_at_ms < ?2
               AND (?3 IS NULL OR lang = ?3)
             ORDER BY started_at_ms ASC",
        )?;
        let rows =
            stmt.query_map(params![from_ms, to_ms, lang], row_to_session)?;
        rows.collect()
    }

    pub fn count_word_events(
        &self,
        lang: &str,
        lemma: &str,
    ) -> rusqlite::Result<u64> {
        self.conn.query_row(
            "SELECT COUNT(*) FROM word_events WHERE lang = ?1 AND lemma = ?2",
            params![lang, lemma],
            |row| row.get::<_, i64>(0).map(|n| n as u64),
        )
    }

    /// Computed bucket for one lemma. `None` = untracked (no events).
    ///
    /// The SQL computes three per-lemma aggregates; `vocab::classify` makes
    /// the call. Known-evidence: marked_known, or anki_seed with a mature
    /// interval. Box-evidence: flagged/mined, or young/suspended anki_seed.
    pub fn bucket_of(
        &self,
        lang: &str,
        lemma: &str,
    ) -> rusqlite::Result<Option<Bucket>> {
        self.conn.query_row(
            "SELECT
                MAX(CASE WHEN kind = 'marked_known'
                           OR (kind = 'anki_seed' AND interval_days IS NOT NULL
                               AND interval_days >= ?3)
                    THEN occurred_at_ms END),
                MAX(CASE WHEN kind IN ('flagged', 'mined')
                           OR (kind = 'anki_seed' AND (interval_days IS NULL
                               OR interval_days < ?3))
                    THEN occurred_at_ms END),
                COUNT(CASE WHEN kind IN ('heard', 'read') THEN 1 END)
             FROM word_events
             WHERE lang = ?1 AND lemma = ?2",
            params![lang, lemma, MATURE_INTERVAL_DAYS],
            |row| {
                let known_at: Option<i64> = row.get(0)?;
                let box_at: Option<i64> = row.get(1)?;
                let exposures: i64 = row.get(2)?;
                Ok(classify(known_at, box_at, exposures as u64))
            },
        )
    }

    /// New + word-box lemmas for a language, most recently seen first.
    /// Known lemmas are excluded by definition.
    pub fn bucket_report(&self, lang: &str) -> rusqlite::Result<BucketReport> {
        let mut stmt = self.conn.prepare(
            "SELECT lemma,
                MAX(CASE WHEN kind = 'marked_known'
                           OR (kind = 'anki_seed' AND interval_days IS NOT NULL
                               AND interval_days >= ?2)
                    THEN occurred_at_ms END) AS known_at,
                MAX(CASE WHEN kind IN ('flagged', 'mined')
                           OR (kind = 'anki_seed' AND (interval_days IS NULL
                               OR interval_days < ?2))
                    THEN occurred_at_ms END) AS box_at,
                COUNT(CASE WHEN kind IN ('heard', 'read') THEN 1 END) AS \
                 exposures,
                COUNT(DISTINCT CASE WHEN kind IN ('heard', 'read')
                    THEN date(occurred_at_ms / 1000, 'unixepoch') END) AS \
                     exposure_days,
                MAX(occurred_at_ms) AS last_seen
             FROM word_events
             WHERE lang = ?1
             GROUP BY lemma
             ORDER BY last_seen DESC",
        )?;

        let mut report = BucketReport {
            new: Vec::new(),
            word_box: Vec::new(),
        };
        let rows =
            stmt.query_map(params![lang, MATURE_INTERVAL_DAYS], |row| {
                let lemma: String = row.get(0)?;
                let known_at: Option<i64> = row.get(1)?;
                let box_at: Option<i64> = row.get(2)?;
                let exposures: i64 = row.get(3)?;
                let exposure_days: i64 = row.get(4)?;
                let last_seen_ms: i64 = row.get(5)?;
                Ok((
                    lemma,
                    known_at,
                    box_at,
                    exposures as u64,
                    exposure_days as u64,
                    last_seen_ms,
                ))
            })?;

        for row in rows {
            let (
                lemma,
                known_at,
                box_at,
                exposures,
                exposure_days,
                last_seen_ms,
            ) = row?;
            let bucket = classify(known_at, box_at, exposures);
            let summary = LemmaSummary {
                lemma,
                exposures,
                exposure_days,
                last_seen_ms,
                // Candidacy is a word-box concept: enough spaced listening
                // that the one-tap graduate confirm is worth showing.
                graduation_candidate: bucket == Some(Bucket::WordBox)
                    && exposure_days >= GRADUATION_EXPOSURE_DAYS,
            };
            match bucket {
                Some(Bucket::New) => report.new.push(summary),
                Some(Bucket::WordBox) => report.word_box.push(summary),
                Some(Bucket::Known) | None => {}
            }
        }
        Ok(report)
    }
}
