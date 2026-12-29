use super::*;

/// A NULL scope is for standalone local use. It never becomes a cloud batch.
pub(crate) struct Outbox<'a> {
    pub(super) conn: &'a Connection,
    pub(super) owner: Option<&'a str>,
}

impl Outbox<'_> {
    // ── New model: token encounters (Level 1) + learning actions ─────────

    /// Idempotent on `id`: replaying a synced/pulled encounter is a no-op.
    pub fn insert_encounter(&self, e: &TokenEncounter) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO token_encounters
                 (id, lang, surface, reading, pos, source, encounter_context, \
                  gloss, hover_dwell_ms, occurred_at_ms, created_at_ms, \
                  outbox_owner, sync_status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, \
                     'queued')",
            params![
                e.id,
                e.lang,
                e.surface,
                e.reading,
                e.pos,
                e.source,
                e.encounter_context.as_str(),
                e.gloss,
                e.hover_dwell_ms,
                e.occurred_at_ms,
                e.created_at_ms,
                self.owner
            ],
        )?;
        Ok(())
    }

    /// Idempotent on `id`: replaying a synced/pulled action is a no-op.
    pub fn insert_action(&self, a: &LearningAction) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO learning_actions
                 (id, kind, lang, lemma, pos, source, interval_days, \
                  occurred_at_ms, created_at_ms, \
                  outbox_owner, sync_status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, \
                     'queued')",
            params![
                a.id,
                a.kind.as_str(),
                a.lang,
                a.lemma,
                a.pos,
                a.source,
                a.interval_days,
                a.occurred_at_ms,
                a.created_at_ms,
                self.owner
            ],
        )?;
        Ok(())
    }

    /// Idempotent on `id`: replaying a session is a no-op.
    ///
    /// Idempotency is load-bearing here in a way it isn't for the other two
    /// streams — a session carries minutes of credit, so a retry that
    /// double-inserted would inflate every downstream stat.
    pub fn insert_session(
        &self,
        s: &EngagementSession,
    ) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO engagement_sessions
                 (id, kind, lang, source, engaged_ms, started_at_ms, \
                  ended_at_ms, tz_offset_min,
                  speaking_ms, spoken_token_count, gloss_mode, \
                  created_at_ms, \
                  outbox_owner, sync_status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, \
                     'queued')",
            params![
                s.id,
                s.kind.as_str(),
                s.lang,
                s.source,
                s.engaged_ms,
                s.started_at_ms,
                s.ended_at_ms,
                s.tz_offset_min,
                s.speaking_ms,
                s.spoken_token_count,
                s.gloss_mode.map(|m| m.as_str()),
                s.created_at_ms,
                self.owner
            ],
        )?;
        Ok(())
    }

    // ── Outbox drain (push-only) ─────────────────────────────────────────

    /// Outbox read: encounters not yet pushed to the cloud, oldest first.
    pub fn pending_encounters(
        &self,
        limit: u32,
    ) -> rusqlite::Result<Vec<TokenEncounter>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, lang, surface, reading, pos, source, \
             encounter_context, gloss, hover_dwell_ms, occurred_at_ms, \
             created_at_ms
             FROM token_encounters
             WHERE outbox_owner IS ?2 AND (sync_status = 'queued'
                 OR (outbox_owner IS NULL AND sync_status = 'pending'))
             ORDER BY created_at_ms ASC
             LIMIT ?1",
        )?;
        let rows =
            stmt.query_map(params![limit, self.owner], row_to_encounter)?;
        rows.collect()
    }

    /// Outbox read: actions not yet pushed to the cloud, oldest first.
    pub fn pending_actions(
        &self,
        limit: u32,
    ) -> rusqlite::Result<Vec<LearningAction>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, lang, lemma, pos, source, interval_days, \
             occurred_at_ms, created_at_ms
             FROM learning_actions
             WHERE outbox_owner IS ?2 AND (sync_status = 'queued'
                 OR (outbox_owner IS NULL AND sync_status = 'pending'))
             ORDER BY created_at_ms ASC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit, self.owner], row_to_action)?;
        rows.collect()
    }

    /// Mark encounters as pushed (cloud acknowledged). Idempotent.
    pub fn mark_encounters_synced(
        &self,
        ids: &[String],
    ) -> rusqlite::Result<()> {
        let now = savi_core::event::now_ms();
        let mut stmt = self.conn.prepare(
            "UPDATE token_encounters SET sync_status = 'synced', synced_at_ms \
             = \
                 ?2 WHERE id = ?1 AND outbox_owner IS ?3",
        )?;
        for id in ids {
            stmt.execute(params![id, now, self.owner])?;
        }
        Ok(())
    }

    /// Mark actions as pushed (cloud acknowledged). Idempotent.
    pub fn mark_actions_synced(&self, ids: &[String]) -> rusqlite::Result<()> {
        let now = savi_core::event::now_ms();
        let mut stmt = self.conn.prepare(
            "UPDATE learning_actions SET sync_status = 'synced', synced_at_ms \
             = \
                 ?2 WHERE id = ?1 AND outbox_owner IS ?3",
        )?;
        for id in ids {
            stmt.execute(params![id, now, self.owner])?;
        }
        Ok(())
    }

    /// Outbox read: sessions not yet pushed to the cloud, oldest first.
    pub fn pending_sessions(
        &self,
        limit: u32,
    ) -> rusqlite::Result<Vec<EngagementSession>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, lang, source, engaged_ms, started_at_ms, \
             ended_at_ms, tz_offset_min,
                    speaking_ms, spoken_token_count, gloss_mode, created_at_ms
             FROM engagement_sessions
             WHERE outbox_owner IS ?2 AND (sync_status = 'queued'
                 OR (outbox_owner IS NULL AND sync_status = 'pending'))
             ORDER BY created_at_ms ASC
             LIMIT ?1",
        )?;
        let rows =
            stmt.query_map(params![limit, self.owner], row_to_session)?;
        rows.collect()
    }

    /// Mark sessions as pushed (cloud acknowledged). Idempotent.
    pub fn mark_sessions_synced(&self, ids: &[String]) -> rusqlite::Result<()> {
        let now = savi_core::event::now_ms();
        let mut stmt = self.conn.prepare(
            "UPDATE engagement_sessions SET sync_status = 'synced', \
                 synced_at_ms = ?2 WHERE id = ?1 AND outbox_owner IS ?3",
        )?;
        for id in ids {
            stmt.execute(params![id, now, self.owner])?;
        }
        Ok(())
    }
}
