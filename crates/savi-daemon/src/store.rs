mod events;
mod migrations;
mod outbox;
mod rows;

use migrations::column_exists;
pub(crate) use outbox::Outbox;
use rows::{row_to_action, row_to_encounter, row_to_session};

use std::path::Path;

use rusqlite::{params, Connection};

use savi_core::encounter::{ActionKind, LearningAction, TokenEncounter};

use savi_core::engagement::{ActivityKind, EngagementSession};

use savi_core::event::LearningEvent;

use savi_core::vocab::{
    classify, Bucket, BucketReport, LemmaSummary, WordEvent,
    GRADUATION_EXPOSURE_DAYS, MATURE_INTERVAL_DAYS,
};

/// Local SQLite event store. Doubles as the sync outbox: every event starts
/// `pending` and is marked `synced` once the cloud acknowledges it.
pub struct EventStore {
    conn: Connection,
}

impl EventStore {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        Self::migrate(&conn)?;
        Ok(Self { conn })
    }

    pub fn open_in_memory() -> rusqlite::Result<Self> {
        let conn = Connection::open_in_memory()?;
        Self::migrate(&conn)?;
        Ok(Self { conn })
    }

    pub(crate) fn outbox<'a>(&'a self, owner: Option<&'a str>) -> Outbox<'a> {
        Outbox {
            conn: &self.conn,
            owner,
        }
    }

    pub fn target_heard(
        &self,
        owner: Option<&str>,
        lang: &str,
        source: &str,
        surface: &str,
        at: i64,
    ) -> rusqlite::Result<bool> {
        self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM token_encounters \
             WHERE lang=?1 AND source=?2 AND surface=?3 \
             AND occurred_at_ms=?4 AND outbox_owner IS ?5)",
            params![lang, source, surface, at, owner],
            |r| r.get(0),
        )
    }

    pub fn target_mine_get(
        &self,
        id: &str,
        account: &str,
    ) -> rusqlite::Result<Option<(String, Option<i64>)>> {
        use rusqlite::OptionalExtension;
        self.conn
            .query_row(
                "SELECT payload, anki_note_id FROM target_mines \
             WHERE id=?1 AND account=?2",
                params![id, account],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
    }

    /// Artifact and Mined action commit together; retries never append evidence
    /// twice.
    pub fn target_mine_save(
        &self,
        owner: Option<&str>,
        account: &str,
        action: &LearningAction,
        payload: &str,
    ) -> rusqlite::Result<bool> {
        let tx = self.conn.unchecked_transaction()?;
        let added = tx.execute(
            "INSERT OR IGNORE INTO target_mines \
             (id,account,payload,created_at_ms) VALUES (?1,?2,?3,?4)",
            params![action.id, account, payload, action.created_at_ms],
        )?;
        if added > 0 {
            self.outbox(owner).insert_action(action)?;
        }
        tx.commit()?;
        Ok(added > 0)
    }

    pub fn target_mine_exported(
        &self,
        id: &str,
        account: &str,
        note_id: i64,
    ) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE target_mines SET anki_note_id=?3 WHERE id=?1 \
             AND account=?2",
            params![id, account, note_id],
        )?;
        Ok(())
    }

    pub fn insert(&self, ev: &LearningEvent) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO events (id, kind, source_app, lang, text, \
             heard_at_ms, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                ev.id,
                ev.kind,
                ev.source_app,
                ev.lang,
                ev.text,
                ev.heard_at_ms,
                ev.created_at_ms
            ],
        )?;
        Ok(())
    }

    /// Outbox read: events not yet pushed to the cloud, oldest first.
    pub fn pending_for_sync(
        &self,
        limit: u32,
    ) -> rusqlite::Result<Vec<LearningEvent>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, source_app, lang, text, heard_at_ms, created_at_ms
             FROM events
             WHERE sync_status = 'pending'
             ORDER BY created_at_ms ASC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit], |row| {
            Ok(LearningEvent {
                id: row.get(0)?,
                kind: row.get(1)?,
                source_app: row.get(2)?,
                lang: row.get(3)?,
                text: row.get(4)?,
                heard_at_ms: row.get(5)?,
                created_at_ms: row.get(6)?,
            })
        })?;
        rows.collect()
    }

    pub fn count_since(&self, since_ms: i64) -> rusqlite::Result<u64> {
        self.conn.query_row(
            "SELECT COUNT(*) FROM events WHERE created_at_ms >= ?1",
            [since_ms],
            |row| row.get::<_, i64>(0).map(|n| n as u64),
        )
    }

    // ── Word events (vocab) ──────────────────────────────────────────────

    /// Idempotent on `id`: replaying a synced/imported event is a no-op.
    pub fn insert_word_event(&self, ev: &WordEvent) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO word_events
                 (id, kind, lang, lemma, pos, source, interval_days, \
                  occurred_at_ms, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                ev.id,
                ev.kind.as_str(),
                ev.lang,
                ev.lemma,
                ev.pos,
                ev.source,
                ev.interval_days,
                ev.occurred_at_ms,
                ev.created_at_ms
            ],
        )?;
        Ok(())
    }
}

/// Read seam: the SQLite store satisfies the projection contract so
/// `vocab::report`/`report_over` run over it unchanged. The cloud's Postgres
/// store will impl the same trait, sharing one projection implementation.
impl savi_core::vocab::EventLog for EventStore {
    type Error = rusqlite::Error;

    fn encounters(&self, lang: &str) -> rusqlite::Result<Vec<TokenEncounter>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, lang, surface, reading, pos, source, \
             encounter_context, gloss, hover_dwell_ms, occurred_at_ms, \
             created_at_ms
             FROM token_encounters
             WHERE lang = ?1
             ORDER BY occurred_at_ms ASC",
        )?;
        let rows = stmt.query_map([lang], row_to_encounter)?;
        rows.collect()
    }

    fn actions(&self, lang: &str) -> rusqlite::Result<Vec<LearningAction>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, lang, lemma, pos, source, interval_days, \
             occurred_at_ms, created_at_ms
             FROM learning_actions
             WHERE lang = ?1
             ORDER BY occurred_at_ms ASC",
        )?;
        let rows = stmt.query_map([lang], row_to_action)?;
        rows.collect()
    }
}

#[cfg(test)]
mod tests;
