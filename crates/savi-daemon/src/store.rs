use std::path::Path;

use rusqlite::{params, Connection};

use savi_core::encounter::{ActionKind, LearningAction, TokenEncounter};
use savi_core::engagement::{ActivityKind, EngagementSession};
use savi_core::event::LearningEvent;
use savi_core::vocab::{
    classify, Bucket, BucketReport, LemmaSummary, WordEvent,
    GRADUATION_EXPOSURE_DAYS, MATURE_INTERVAL_DAYS,
};

/// Shared by migrations 6 and 7 — see the note in `migrate` about the
/// SV-20/SV-21 `user_version` collision. `IF NOT EXISTS` throughout, so
/// applying it twice is a no-op.
const ENGAGEMENT_SESSIONS_DDL: &str =
    "CREATE TABLE IF NOT EXISTS engagement_sessions (
    id             TEXT PRIMARY KEY,
    kind           TEXT NOT NULL,
    lang           TEXT NOT NULL,
    source         TEXT,
    engaged_ms     INTEGER NOT NULL,
    started_at_ms  INTEGER NOT NULL,
    ended_at_ms    INTEGER NOT NULL,
    tz_offset_min  INTEGER NOT NULL DEFAULT 0,
    speaking_ms        INTEGER,
    spoken_token_count INTEGER,
    gloss_mode         TEXT,
    created_at_ms  INTEGER NOT NULL,
    sync_status    TEXT NOT NULL DEFAULT 'pending',
    sync_attempts  INTEGER NOT NULL DEFAULT 0,
    synced_at_ms   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_engagement_sessions_lang
    ON engagement_sessions (lang, started_at_ms);
CREATE INDEX IF NOT EXISTS idx_engagement_sessions_outbox
    ON engagement_sessions (sync_status, created_at_ms);";

/// Does `table` already have `column`? SQLite has no `ADD COLUMN IF NOT
/// EXISTS`, and a duplicate add is a hard error.
fn column_exists(
    conn: &Connection,
    table: &str,
    column: &str,
) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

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

    fn migrate(conn: &Connection) -> rusqlite::Result<()> {
        let version: i64 =
            conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version < 1 {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS events (
                    id            TEXT PRIMARY KEY,
                    kind          TEXT NOT NULL,
                    source_app    TEXT,
                    lang          TEXT,
                    text          TEXT NOT NULL,
                    heard_at_ms   INTEGER NOT NULL,
                    created_at_ms INTEGER NOT NULL,
                    sync_status   TEXT NOT NULL DEFAULT 'pending',
                    sync_attempts INTEGER NOT NULL DEFAULT 0,
                    synced_at_ms  INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_events_outbox
                    ON events (sync_status, created_at_ms);
                PRAGMA user_version = 1;",
            )?;
        }
        if version < 2 {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS word_events (
                    id             TEXT PRIMARY KEY,
                    kind           TEXT NOT NULL,
                    lang           TEXT NOT NULL,
                    lemma          TEXT NOT NULL,
                    pos            TEXT,
                    source         TEXT,
                    interval_days  INTEGER,
                    occurred_at_ms INTEGER NOT NULL,
                    created_at_ms  INTEGER NOT NULL,
                    sync_status    TEXT NOT NULL DEFAULT 'pending',
                    sync_attempts  INTEGER NOT NULL DEFAULT 0,
                    synced_at_ms   INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_word_events_lemma
                    ON word_events (lang, lemma, occurred_at_ms);
                CREATE INDEX IF NOT EXISTS idx_word_events_outbox
                    ON word_events (sync_status, created_at_ms);
                PRAGMA user_version = 2;",
            )?;
        }
        if version < 3 {
            // Restructure 2026-06: the Level-1/Level-2 split. Raw surface
            // encounters (Level 1, lemmatized only at Level 2 in the cloud) and
            // deliberate lemma-resolved actions become separate append-only
            // source streams, each pushed to the cloud (push-only — no cursor).
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS token_encounters (
                    id             TEXT PRIMARY KEY,
                    lang           TEXT NOT NULL,
                    surface        TEXT NOT NULL,
                    reading        TEXT,
                    pos            TEXT,
                    source         TEXT,
                    occurred_at_ms INTEGER NOT NULL,
                    created_at_ms  INTEGER NOT NULL,
                    sync_status    TEXT NOT NULL DEFAULT 'pending',
                    sync_attempts  INTEGER NOT NULL DEFAULT 0,
                    synced_at_ms   INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_token_encounters_lang
                    ON token_encounters (lang, occurred_at_ms);
                CREATE INDEX IF NOT EXISTS idx_token_encounters_outbox
                    ON token_encounters (sync_status, created_at_ms);

                CREATE TABLE IF NOT EXISTS learning_actions (
                    id             TEXT PRIMARY KEY,
                    kind           TEXT NOT NULL,
                    lang           TEXT NOT NULL,
                    lemma          TEXT NOT NULL,
                    pos            TEXT,
                    source         TEXT,
                    interval_days  INTEGER,
                    occurred_at_ms INTEGER NOT NULL,
                    created_at_ms  INTEGER NOT NULL,
                    sync_status    TEXT NOT NULL DEFAULT 'pending',
                    sync_attempts  INTEGER NOT NULL DEFAULT 0,
                    synced_at_ms   INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_learning_actions_lemma
                    ON learning_actions (lang, lemma, occurred_at_ms);
                CREATE INDEX IF NOT EXISTS idx_learning_actions_outbox
                    ON learning_actions (sync_status, created_at_ms);
                PRAGMA user_version = 3;",
            )?;
        }
        if version < 4 {
            // Gloss labeling (SV-12/13 watching UX): whether an inline gloss
            // was displayed for the token at encounter time. Aided vs bare
            // exposure is a Level-2 signal; historical rows default to bare.
            conn.execute_batch(
                "ALTER TABLE token_encounters
                    ADD COLUMN glossed INTEGER NOT NULL DEFAULT 0;
                PRAGMA user_version = 4;",
            )?;
        }
        if version < 5 {
            // The boolean grew into a three-way context: bare (unaided —
            // retrieval opportunity) / glossed (inline label shown — passive)
            // / hover_glossed (revealed on demand — active lookup). Backfill
            // the short-lived boolean, then drop it.
            conn.execute_batch(
                "ALTER TABLE token_encounters
                    ADD COLUMN encounter_context TEXT NOT NULL DEFAULT 'bare';
                UPDATE token_encounters SET encounter_context = 'glossed' \
                 WHERE glossed = 1;
                ALTER TABLE token_encounters DROP COLUMN glossed;
                PRAGMA user_version = 5;",
            )?;
        }
        if version < 6 {
            // SV-21: engaged learning time — the third source stream. Neither
            // table above can express duration: an encounter is an instant, and
            // attentive listening that turns up no new vocabulary writes
            // nothing at all. All instants are epoch ms (UTC); `tz_offset_min`
            // is the device's offset AT CAPTURE TIME so a later move to another
            // timezone can't retroactively re-bucket past days.
            conn.execute_batch(ENGAGEMENT_SESSIONS_DDL)?;
            conn.execute_batch("PRAGMA user_version = 6;")?;
        }
        if version < 7 {
            // SV-20: persist the translation label that was on screen for
            // glossed/hover-glossed tokens. Links a target-language word to the
            // known-language sense the user actually saw — the review scheduler
            // keys sense pairs off it. NULL for bare encounters and all prior
            // history.
            //
            // SV-20 originally shipped this AS user_version 6, which SV-21's
            // engagement_sessions also claimed — the two branches were
            // developed in parallel and never saw each other. The collision is
            // resolved in favour of SV-21's numbering (its branch was pushed
            // first and may already have been run), so this step moved to 7.
            //
            // Which means a machine that ran the SV-20 build sits at 6 with the
            // gloss column and NO engagement_sessions table. Both steps are
            // therefore re-asserted defensively rather than assumed: the table
            // creation is `IF NOT EXISTS`, and the column is added only when
            // absent (`ALTER TABLE ADD COLUMN` errors on a duplicate).
            conn.execute_batch(ENGAGEMENT_SESSIONS_DDL)?;
            if !column_exists(conn, "token_encounters", "gloss")? {
                conn.execute_batch(
                    "ALTER TABLE token_encounters ADD COLUMN gloss TEXT;",
                )?;
            }
            conn.execute_batch("PRAGMA user_version = 7;")?;
        }
        if version < 8 {
            // SV-30 measured WPM: speech-exposure stats on engagement sessions
            // (overlap-merged speech ms + raw token count + the session's gloss
            // mode). Nullable — history and stat-less emitters read as "no
            // datum", never as zero WPM. Fresh DBs get the columns from the
            // DDL above; the guards keep the replay idempotent for them.
            for (column, ty) in [
                ("speaking_ms", "INTEGER"),
                ("spoken_token_count", "INTEGER"),
                ("gloss_mode", "TEXT"),
            ] {
                if !column_exists(conn, "engagement_sessions", column)? {
                    conn.execute_batch(&format!(
                        "ALTER TABLE engagement_sessions ADD COLUMN {column} \
                             {ty};"
                    ))?;
                }
            }
            conn.execute_batch("PRAGMA user_version = 8;")?;
        }
        if version < 9 {
            // How long a revealed hover label was actually READ (2026-08-18).
            //
            // Nullable, never backfilled: NULL means "no qualifying dwell
            // claimed", which is the honest reading of every pre-existing row
            // — the log mixes deliberate lookups with cursors crossing the
            // subtitle, and nothing recorded can tell them apart after the
            // fact. Level 2 keeps NULL rows on their original treatment, so
            // this migration changes the meaning of exactly zero history.
            if !column_exists(conn, "token_encounters", "hover_dwell_ms")? {
                conn.execute_batch(
                    "ALTER TABLE token_encounters ADD COLUMN hover_dwell_ms \
                         INTEGER;",
                )?;
            }
            conn.execute_batch("PRAGMA user_version = 9;")?;
        }
        if version < 10 {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS target_mines (
                id TEXT PRIMARY KEY, account TEXT NOT NULL, payload TEXT NOT \
                 NULL,
                anki_note_id INTEGER, created_at_ms INTEGER NOT NULL
            ); PRAGMA user_version = 10;",
            )?;
        }
        if version < 11 {
            // Older rows have no reliable owner. Leave them local.
            let tx = conn.unchecked_transaction()?;
            for table in [
                "token_encounters",
                "learning_actions",
                "engagement_sessions",
            ] {
                if !column_exists(&tx, table, "outbox_owner")? {
                    tx.execute_batch(&format!(
                        "ALTER TABLE {table} ADD COLUMN outbox_owner TEXT;"
                    ))?;
                }
                // A downgraded shell selects every 'pending' row without
                // checking owners. Keep this queue invisible to that reader.
                tx.execute_batch(&format!(
                    "UPDATE {table} SET sync_status='queued' \
                     WHERE sync_status='pending';"
                ))?;
                tx.execute_batch(&format!(
                    "CREATE INDEX IF NOT EXISTS idx_{table}_owner \
                     ON {table}(outbox_owner, sync_status, created_at_ms);"
                ))?;
            }
            tx.execute_batch("PRAGMA user_version = 11;")?;
            tx.commit()?;
        }
        Ok(())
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

/// A NULL scope is for standalone local use. It never becomes a cloud batch.
pub(crate) struct Outbox<'a> {
    conn: &'a Connection,
    owner: Option<&'a str>,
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

/// Column order: `id, lang, surface, reading, pos, source, encounter_context,
/// gloss, hover_dwell_ms, occurred_at_ms, created_at_ms`. Every encounter
/// SELECT must match.
fn row_to_encounter(row: &rusqlite::Row) -> rusqlite::Result<TokenEncounter> {
    let context_str: String = row.get(6)?;
    Ok(TokenEncounter {
        id: row.get(0)?,
        lang: row.get(1)?,
        surface: row.get(2)?,
        reading: row.get(3)?,
        pos: row.get(4)?,
        source: row.get(5)?,
        // Unknown strings (a future kind read by an old build) degrade to bare
        // rather than failing the whole projection read.
        encounter_context: savi_core::encounter::EncounterContext::parse(
            &context_str,
        )
        .unwrap_or_default(),
        gloss: row.get(7)?,
        hover_dwell_ms: row.get(8)?,
        occurred_at_ms: row.get(9)?,
        created_at_ms: row.get(10)?,
    })
}

/// Column order: `id, kind, lang, source, engaged_ms, started_at_ms,
/// ended_at_ms, tz_offset_min, speaking_ms, spoken_token_count, gloss_mode,
/// created_at_ms`. Every session SELECT must match.
fn row_to_session(row: &rusqlite::Row) -> rusqlite::Result<EngagementSession> {
    let kind_str: String = row.get(1)?;
    let gloss_str: Option<String> = row.get(10)?;
    Ok(EngagementSession {
        id: row.get(0)?,
        // An unknown kind (a row written by a newer build) degrades to the
        // shallowest bucket rather than failing the whole outbox drain — a
        // stuck drain would block every other stream too.
        kind: ActivityKind::parse(&kind_str).unwrap_or(ActivityKind::Ambient),
        lang: row.get(2)?,
        source: row.get(3)?,
        engaged_ms: row.get(4)?,
        started_at_ms: row.get(5)?,
        ended_at_ms: row.get(6)?,
        tz_offset_min: row.get(7)?,
        speaking_ms: row.get(8)?,
        spoken_token_count: row.get(9)?,
        // Same posture as `kind`: an unknown mode degrades, never wedges.
        gloss_mode: gloss_str
            .as_deref()
            .and_then(savi_core::engagement::GlossMode::parse),
        created_at_ms: row.get(11)?,
    })
}

/// Column order: `id, kind, lang, lemma, pos, source, interval_days,
/// occurred_at_ms, created_at_ms`. Every action SELECT must match.
fn row_to_action(row: &rusqlite::Row) -> rusqlite::Result<LearningAction> {
    let kind_str: String = row.get(1)?;
    let kind = ActionKind::parse(&kind_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            1,
            rusqlite::types::Type::Text,
            format!("unknown action kind: {kind_str}").into(),
        )
    })?;
    Ok(LearningAction {
        id: row.get(0)?,
        kind,
        lang: row.get(2)?,
        lemma: row.get(3)?,
        pos: row.get(4)?,
        source: row.get(5)?,
        interval_days: row.get(6)?,
        occurred_at_ms: row.get(7)?,
        created_at_ms: row.get(8)?,
    })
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
mod tests {
    use super::*;

    #[test]
    fn insert_and_read_back_round_trip() {
        let store = EventStore::open_in_memory().unwrap();
        let ev = LearningEvent::new_heard("hola mundo", Some("Spotify".into()));
        store.insert(&ev).unwrap();

        let pending = store.pending_for_sync(10).unwrap();
        assert_eq!(pending, vec![ev]);
    }

    #[test]
    fn pending_for_sync_returns_oldest_first_and_respects_limit() {
        let store = EventStore::open_in_memory().unwrap();
        let mut older = LearningEvent::new_heard("first", None);
        older.created_at_ms -= 1000;
        let newer = LearningEvent::new_heard("second", None);
        store.insert(&newer).unwrap();
        store.insert(&older).unwrap();

        let pending = store.pending_for_sync(1).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].text, "first");
    }

    #[test]
    fn count_since_filters_by_time() {
        let store = EventStore::open_in_memory().unwrap();
        let ev = LearningEvent::new_heard("hola", None);
        store.insert(&ev).unwrap();

        assert_eq!(store.count_since(ev.created_at_ms - 1).unwrap(), 1);
        assert_eq!(store.count_since(ev.created_at_ms + 1).unwrap(), 0);
    }

    // ── Word events + bucket projections ─────────────────────────────────

    fn heard_at(lang: &str, lemma: &str, at_ms: i64) -> WordEvent {
        let mut ev =
            WordEvent::heard(lang, lemma, Some("episode:e1:line:1".into()));
        ev.occurred_at_ms = at_ms;
        ev
    }

    fn flagged_at(lang: &str, lemma: &str, at_ms: i64) -> WordEvent {
        let mut ev =
            WordEvent::flagged(lang, lemma, Some("episode:e1:line:2".into()));
        ev.occurred_at_ms = at_ms;
        ev
    }

    fn seed_at(
        lang: &str,
        lemma: &str,
        interval: i64,
        at_ms: i64,
    ) -> WordEvent {
        let mut ev = WordEvent::anki_seed(lang, lemma, interval, "Mining");
        ev.occurred_at_ms = at_ms;
        ev
    }

    fn marked_known_at(lang: &str, lemma: &str, at_ms: i64) -> WordEvent {
        let mut ev = WordEvent::marked_known(lang, lemma);
        ev.occurred_at_ms = at_ms;
        ev
    }

    #[test]
    fn word_event_insert_is_idempotent_on_id() {
        let store = EventStore::open_in_memory().unwrap();
        let ev = heard_at("ja", "黙秘", 1000);
        store.insert_word_event(&ev).unwrap();
        store.insert_word_event(&ev).unwrap(); // replay must be a no-op
        assert_eq!(store.count_word_events("ja", "黙秘").unwrap(), 1);
    }

    #[test]
    fn untracked_lemma_has_no_bucket() {
        let store = EventStore::open_in_memory().unwrap();
        assert_eq!(store.bucket_of("ja", "未知").unwrap(), None);
    }

    #[test]
    fn first_exposure_lands_in_bucket_new() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&heard_at("ja", "黙秘", 1000))
            .unwrap();
        assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::New));
    }

    #[test]
    fn second_exposure_moves_to_word_box() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&heard_at("ja", "黙秘", 1000))
            .unwrap();
        store
            .insert_word_event(&heard_at("ja", "黙秘", 2000))
            .unwrap();
        assert_eq!(
            store.bucket_of("ja", "黙秘").unwrap(),
            Some(Bucket::WordBox)
        );
    }

    #[test]
    fn flagged_on_first_encounter_goes_straight_to_word_box() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&flagged_at("ja", "容疑者", 1000))
            .unwrap();
        assert_eq!(
            store.bucket_of("ja", "容疑者").unwrap(),
            Some(Bucket::WordBox)
        );
    }

    #[test]
    fn mature_anki_seed_is_known_young_is_word_box() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&seed_at(
                "ja",
                "承認",
                MATURE_INTERVAL_DAYS,
                1000,
            ))
            .unwrap();
        store
            .insert_word_event(&seed_at(
                "ja",
                "弊社",
                MATURE_INTERVAL_DAYS - 1,
                1000,
            ))
            .unwrap();
        assert_eq!(store.bucket_of("ja", "承認").unwrap(), Some(Bucket::Known));
        assert_eq!(
            store.bucket_of("ja", "弊社").unwrap(),
            Some(Bucket::WordBox)
        );
    }

    #[test]
    fn marked_known_wins_over_older_flag_and_later_flag_redemotes() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&flagged_at("ja", "取締役", 1000))
            .unwrap();
        store
            .insert_word_event(&marked_known_at("ja", "取締役", 2000))
            .unwrap();
        assert_eq!(
            store.bucket_of("ja", "取締役").unwrap(),
            Some(Bucket::Known)
        );

        // The user flags it again later — their latest signal wins.
        store
            .insert_word_event(&flagged_at("ja", "取締役", 3000))
            .unwrap();
        assert_eq!(
            store.bucket_of("ja", "取締役").unwrap(),
            Some(Bucket::WordBox)
        );
    }

    #[test]
    fn exposures_after_known_do_not_demote() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&marked_known_at("ja", "続ける", 1000))
            .unwrap();
        for t in 0..10 {
            store
                .insert_word_event(&heard_at("ja", "続ける", 2000 + t))
                .unwrap();
        }
        assert_eq!(
            store.bucket_of("ja", "続ける").unwrap(),
            Some(Bucket::Known)
        );
    }

    #[test]
    fn anki_reimport_maturation_flows_to_known() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&seed_at("ja", "黙秘", 5, 1000))
            .unwrap();
        assert_eq!(
            store.bucket_of("ja", "黙秘").unwrap(),
            Some(Bucket::WordBox)
        );

        // Re-import a month later: the card matured.
        store
            .insert_word_event(&seed_at(
                "ja",
                "黙秘",
                MATURE_INTERVAL_DAYS + 10,
                2000,
            ))
            .unwrap();
        assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::Known));
    }

    #[test]
    fn bucket_report_partitions_and_excludes_known() {
        let store = EventStore::open_in_memory().unwrap();
        // New: one exposure.
        store
            .insert_word_event(&heard_at("ja", "黙秘", 1000))
            .unwrap();
        // WordBox: two exposures.
        store
            .insert_word_event(&heard_at("ja", "容疑者", 1000))
            .unwrap();
        store
            .insert_word_event(&heard_at("ja", "容疑者", 5000))
            .unwrap();
        // Known: must not appear.
        store
            .insert_word_event(&marked_known_at("ja", "承認", 1000))
            .unwrap();
        store
            .insert_word_event(&heard_at("ja", "承認", 2000))
            .unwrap();

        let report = store.bucket_report("ja").unwrap();
        assert_eq!(
            report.new,
            vec![LemmaSummary {
                lemma: "黙秘".into(),
                exposures: 1,
                exposure_days: 1,
                last_seen_ms: 1000,
                graduation_candidate: false,
            }]
        );
        assert_eq!(
            report.word_box,
            vec![LemmaSummary {
                lemma: "容疑者".into(),
                exposures: 2,
                exposure_days: 1, // both exposures fall on the same epoch day
                last_seen_ms: 5000,
                graduation_candidate: false,
            }]
        );
    }

    #[test]
    fn bucket_report_is_language_scoped_and_recency_sorted() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&heard_at("ja", "黙秘", 1000))
            .unwrap();
        store
            .insert_word_event(&heard_at("es", "sospechoso", 9000))
            .unwrap();
        // Two new ja lemmas, later one first.
        store
            .insert_word_event(&heard_at("ja", "弊社", 8000))
            .unwrap();

        let report = store.bucket_report("ja").unwrap();
        let lemmas: Vec<&str> =
            report.new.iter().map(|s| s.lemma.as_str()).collect();
        assert_eq!(lemmas, vec!["弊社", "黙秘"]);
        assert!(report.word_box.is_empty());
    }

    #[test]
    fn flagged_only_lemma_reports_zero_exposures_with_flag_time_as_last_seen() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&flagged_at("ja", "黙秘", 4000))
            .unwrap();

        let report = store.bucket_report("ja").unwrap();
        assert_eq!(
            report.word_box,
            vec![LemmaSummary {
                lemma: "黙秘".into(),
                exposures: 0,
                exposure_days: 0,
                last_seen_ms: 4000,
                graduation_candidate: false,
            }]
        );
    }

    // ── Graduation candidacy (M3) ─────────────────────────────────────────

    const DAY_MS: i64 = 86_400_000;

    #[test]
    fn five_distinct_exposure_days_make_a_word_box_lemma_a_candidate() {
        let store = EventStore::open_in_memory().unwrap();
        for day in 0..GRADUATION_EXPOSURE_DAYS as i64 {
            store
                .insert_word_event(&heard_at(
                    "ja",
                    "黙秘",
                    day * DAY_MS + 3_600_000,
                ))
                .unwrap();
        }

        let report = store.bucket_report("ja").unwrap();
        assert_eq!(report.word_box.len(), 1);
        let entry = &report.word_box[0];
        assert_eq!(entry.exposure_days, GRADUATION_EXPOSURE_DAYS);
        assert!(entry.graduation_candidate);
        // Candidacy never auto-graduates: bucket stays WordBox until the
        // user's one-tap confirm writes marked_known.
        assert_eq!(
            store.bucket_of("ja", "黙秘").unwrap(),
            Some(Bucket::WordBox)
        );
    }

    #[test]
    fn same_day_repeats_count_one_exposure_day() {
        let store = EventStore::open_in_memory().unwrap();
        for hour in 0..6 {
            store
                .insert_word_event(&heard_at("ja", "容疑者", hour * 3_600_000))
                .unwrap();
        }

        let report = store.bucket_report("ja").unwrap();
        let entry = &report.word_box[0];
        assert_eq!(entry.exposures, 6);
        assert_eq!(entry.exposure_days, 1);
        assert!(!entry.graduation_candidate);
    }

    #[test]
    fn four_days_is_not_yet_a_candidate() {
        let store = EventStore::open_in_memory().unwrap();
        for day in 0..(GRADUATION_EXPOSURE_DAYS as i64 - 1) {
            store
                .insert_word_event(&heard_at("ja", "弊社", day * DAY_MS))
                .unwrap();
        }

        let report = store.bucket_report("ja").unwrap();
        assert!(!report.word_box[0].graduation_candidate);
        assert_eq!(
            report.word_box[0].exposure_days,
            GRADUATION_EXPOSURE_DAYS - 1
        );
    }

    // ── New model: encounters + actions through the EventLog seam ─────────

    fn enc_at(lang: &str, surface: &str, at_ms: i64) -> TokenEncounter {
        let mut e = TokenEncounter::new(
            lang,
            surface,
            Some("episode:e1:line:1".into()),
        );
        e.occurred_at_ms = at_ms;
        e
    }

    #[test]
    fn offline_outbox_survives_restart_and_conflicting_retry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("offline.db");
        let mut e = enc_at("es", "casa", 1000);
        let mut a = LearningAction::flagged("es", "casa", None);
        assert_ne!(a.id, e.id);
        {
            let store = EventStore::open(&path).unwrap();
            let queue = store.outbox(None);
            queue.insert_encounter(&e).unwrap();
            queue.insert_action(&a).unwrap();
            // The process exits without an upload or acknowledgement.
        }
        let store = EventStore::open(&path).unwrap();
        let queue = store.outbox(None);
        e.surface = "other".into();
        a.lemma = "other".into();
        queue.insert_encounter(&e).unwrap();
        queue.insert_action(&a).unwrap();
        let events = queue.pending_encounters(10).unwrap();
        let actions = queue.pending_actions(10).unwrap();
        assert_eq!((events.len(), actions.len()), (1, 1));
        assert_eq!(events[0].surface, "casa");
        assert_eq!(actions[0].lemma, "casa");
    }

    #[test]
    fn insert_encounter_is_idempotent_on_id() {
        let store = EventStore::open_in_memory().unwrap();
        let e = enc_at("ja", "黙秘", 1000);
        store.outbox(None).insert_encounter(&e).unwrap();
        store.outbox(None).insert_encounter(&e).unwrap();
        let encs =
            savi_core::vocab::EventLog::encounters(&store, "ja").unwrap();
        assert_eq!(encs.len(), 1);
        assert_eq!(encs[0].surface, "黙秘");
    }

    #[test]
    fn encounter_context_round_trips_through_store_and_outbox() {
        use savi_core::encounter::EncounterContext;

        let store = EventStore::open_in_memory().unwrap();
        let mut aided = enc_at("es", "gato", 1000);
        aided.encounter_context = EncounterContext::Glossed;
        store.outbox(None).insert_encounter(&aided).unwrap();
        let mut looked_up = enc_at("es", "perro", 2000);
        looked_up.encounter_context = EncounterContext::HoverGlossed;
        store.outbox(None).insert_encounter(&looked_up).unwrap();
        store
            .outbox(None)
            .insert_encounter(&enc_at("es", "casa", 3000))
            .unwrap();

        let encs =
            savi_core::vocab::EventLog::encounters(&store, "es").unwrap();
        assert_eq!(
            encs.iter()
                .map(|e| (e.surface.as_str(), e.encounter_context))
                .collect::<Vec<_>>(),
            vec![
                ("gato", EncounterContext::Glossed),
                ("perro", EncounterContext::HoverGlossed),
                ("casa", EncounterContext::Bare),
            ]
        );
        // The outbox read (what syncs to the cloud) carries the context too.
        let pending = store.outbox(None).pending_encounters(10).unwrap();
        assert_eq!(
            pending
                .iter()
                .filter(|e| e.encounter_context != EncounterContext::Bare)
                .count(),
            2
        );
    }

    #[test]
    fn report_through_eventlog_partitions_and_excludes_known() {
        let store = EventStore::open_in_memory().unwrap();
        // New: one exposure.
        store
            .outbox(None)
            .insert_encounter(&enc_at("ja", "黙秘", 1000))
            .unwrap();
        // WordBox: two exposures.
        store
            .outbox(None)
            .insert_encounter(&enc_at("ja", "容疑者", 1000))
            .unwrap();
        store
            .outbox(None)
            .insert_encounter(&enc_at("ja", "容疑者", 5000))
            .unwrap();
        // Known via marked-known action: must not appear.
        let mut k = LearningAction::marked_known("ja", "承認");
        k.occurred_at_ms = 1000;
        store.outbox(None).insert_action(&k).unwrap();
        store
            .outbox(None)
            .insert_encounter(&enc_at("ja", "承認", 2000))
            .unwrap();

        // Identity lemmatizer (surface == lemma) keeps the test analyzer-free.
        let report =
            savi_core::vocab::report(&store, "ja", |e| Some(e.surface.clone()))
                .unwrap();
        assert_eq!(
            report
                .new
                .iter()
                .map(|s| s.lemma.as_str())
                .collect::<Vec<_>>(),
            vec!["黙秘"]
        );
        assert_eq!(
            report
                .word_box
                .iter()
                .map(|s| s.lemma.as_str())
                .collect::<Vec<_>>(),
            vec!["容疑者"]
        );
    }

    #[test]
    fn actions_round_trip_through_eventlog_preserve_kind() {
        let store = EventStore::open_in_memory().unwrap();
        let seed = LearningAction::anki_seed("ja", "黙秘", 30, "Mining");
        store.outbox(None).insert_action(&seed).unwrap();
        let got = savi_core::vocab::EventLog::actions(&store, "ja").unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, ActionKind::AnkiSeed);
        assert_eq!(got[0].interval_days, Some(30));
    }

    // ── Outbox drain (push-only) ─────────────────────────────────────────

    #[test]
    fn pending_drains_and_mark_synced_clears_the_outbox() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .outbox(None)
            .insert_encounter(&TokenEncounter::new("ja", "黙秘", None))
            .unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::flagged("ja", "容疑者", None))
            .unwrap();

        let pe = store.outbox(None).pending_encounters(100).unwrap();
        let pa = store.outbox(None).pending_actions(100).unwrap();
        assert_eq!((pe.len(), pa.len()), (1, 1));

        store
            .outbox(None)
            .mark_encounters_synced(
                &pe.iter().map(|e| e.id.clone()).collect::<Vec<_>>(),
            )
            .unwrap();
        store
            .outbox(None)
            .mark_actions_synced(
                &pa.iter().map(|a| a.id.clone()).collect::<Vec<_>>(),
            )
            .unwrap();
        assert!(store
            .outbox(None)
            .pending_encounters(100)
            .unwrap()
            .is_empty());
        assert!(store.outbox(None).pending_actions(100).unwrap().is_empty());
    }

    fn a_session(
        id: &str,
        kind: ActivityKind,
        started_at_ms: i64,
    ) -> EngagementSession {
        EngagementSession {
            id: id.into(),
            kind,
            lang: "es".into(),
            source: Some("watch:netflix:80209013".into()),
            engaged_ms: 60_000,
            started_at_ms,
            ended_at_ms: started_at_ms + 60_000,
            tz_offset_min: -180,
            speaking_ms: None,
            spoken_token_count: None,
            gloss_mode: None,
            created_at_ms: started_at_ms,
        }
    }

    #[test]
    fn outbox_upgrades_partial_v10_without_assigning_legacy_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("upgrade.db");
        {
            let store = EventStore::open(&path).unwrap();
            let session = a_session("local", ActivityKind::Listen, 500);
            store.outbox(None).insert_session(&session).unwrap();
            store
                .conn
                .execute_batch(
                    "DROP INDEX idx_token_encounters_owner;
                 DROP INDEX idx_learning_actions_owner;
                 DROP INDEX idx_engagement_sessions_owner;
                 ALTER TABLE token_encounters DROP COLUMN outbox_owner;
                 ALTER TABLE engagement_sessions DROP COLUMN outbox_owner;
                 UPDATE engagement_sessions SET sync_status='pending';
                 PRAGMA user_version = 10;",
                )
                .unwrap();
        }
        let store = EventStore::open(&path).unwrap();
        let a = store.outbox(Some("alice"));
        assert!(a.pending_sessions(1).unwrap().is_empty());
        a.insert_session(&a_session("a", ActivityKind::Listen, 500))
            .unwrap();
        a.insert_action(&LearningAction::flagged("es", "hola", None))
            .unwrap();
        a.insert_encounter(&enc_at("es", "hola", 500)).unwrap();
        for table in [
            "learning_actions",
            "token_encounters",
            "engagement_sessions",
        ] {
            let sql = format!(
                "SELECT count(*) FROM {table} WHERE sync_status='pending'"
            );
            let legacy: i64 =
                store.conn.query_row(&sql, [], |r| r.get(0)).unwrap();
            assert_eq!(legacy, 0);
        }
        let local = store.outbox(None).pending_sessions(1).unwrap();
        assert_eq!(local[0].id, "local");
        assert_eq!(a.pending_sessions(1).unwrap()[0].id, "a");
    }

    #[test]
    fn standalone_outbox_drains_rollback_writes_after_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rollback.db");
        {
            let store = EventStore::open(&path).unwrap();
            store
                .conn
                .execute(
                    "INSERT INTO engagement_sessions
                 (id, kind, lang, engaged_ms, started_at_ms, ended_at_ms,
                  tz_offset_min, created_at_ms, sync_status)
                 VALUES
                 ('rollback', 'watch', 'es', 1000, 0, 1000,
                  0, 1000, 'pending')",
                    [],
                )
                .unwrap();
        }
        let store = EventStore::open(&path).unwrap();
        assert!(store
            .outbox(Some("alice"))
            .pending_sessions(10)
            .unwrap()
            .is_empty());
        let local = store.outbox(None);
        assert_eq!(local.pending_sessions(10).unwrap()[0].id, "rollback");
        local.mark_sessions_synced(&["rollback".into()]).unwrap();
        assert!(local.pending_sessions(10).unwrap().is_empty());
    }

    #[test]
    fn outbox_preserves_unowned_and_owned_rows_across_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("local.db");
        let add = |store: &EventStore, owner, id| {
            let outbox = store.outbox(owner);
            let s = a_session(id, ActivityKind::Watch, 1_000);
            outbox.insert_session(&s).unwrap();
            outbox.insert_encounter(&enc_at("ja", id, 1_000)).unwrap();
            let action = LearningAction::flagged("ja", id, None);
            outbox.insert_action(&action).unwrap();
        };
        {
            let store = EventStore::open(&path).unwrap();
            add(&store, None, "offline");
            add(&store, Some("a"), "alice");
            add(&store, Some("b"), "bob");
        }
        let store = EventStore::open(&path).unwrap();
        for (owner, id) in
            [(None, "offline"), (Some("a"), "alice"), (Some("b"), "bob")]
        {
            let outbox = store.outbox(owner);
            let sessions = outbox.pending_sessions(10).unwrap();
            let words = outbox.pending_encounters(10).unwrap();
            let actions = outbox.pending_actions(10).unwrap();
            assert_eq!(sessions.len(), 1);
            assert_eq!(words.len(), 1);
            assert_eq!(actions.len(), 1);
            assert_eq!(sessions[0].id, id);
            assert_eq!(words[0].surface, id);
            assert_eq!(actions[0].lemma, id);
        }
    }

    #[test]
    fn sessions_drain_and_mark_synced_clears_the_outbox() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .outbox(None)
            .insert_session(&a_session("s1", ActivityKind::Watch, 1_000))
            .unwrap();
        store
            .outbox(None)
            .insert_session(&a_session("s2", ActivityKind::Listen, 2_000))
            .unwrap();

        let pending = store.outbox(None).pending_sessions(100).unwrap();
        assert_eq!(pending.len(), 2);
        // Every field must survive the round-trip, including the capture-time
        // offset — it can never be reconstructed later.
        assert_eq!(pending[0].kind, ActivityKind::Watch);
        assert_eq!(pending[0].tz_offset_min, -180);
        assert_eq!(
            pending[0].source.as_deref(),
            Some("watch:netflix:80209013")
        );
        assert_eq!(pending[0].engaged_ms, 60_000);

        store
            .outbox(None)
            .mark_sessions_synced(
                &pending.iter().map(|s| s.id.clone()).collect::<Vec<_>>(),
            )
            .unwrap();
        assert!(store.outbox(None).pending_sessions(100).unwrap().is_empty());
    }

    #[test]
    fn inserting_the_same_session_twice_credits_it_once() {
        // A session carries minutes of credit, so a retried write that
        // double-inserted would inflate every downstream stat.
        let store = EventStore::open_in_memory().unwrap();
        let s = a_session("dup", ActivityKind::Relisten, 1_000);
        store.outbox(None).insert_session(&s).unwrap();
        store.outbox(None).insert_session(&s).unwrap();
        assert_eq!(store.outbox(None).pending_sessions(100).unwrap().len(), 1);
    }

    #[test]
    fn sessions_between_is_half_open_and_lang_scoped() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .outbox(None)
            .insert_session(&a_session("s1", ActivityKind::Watch, 1_000))
            .unwrap();
        let mut ja = a_session("s2", ActivityKind::Watch, 2_000);
        ja.lang = "ja".into();
        store.outbox(None).insert_session(&ja).unwrap();

        assert_eq!(store.sessions_between(None, 0, 10_000).unwrap().len(), 2);
        assert_eq!(
            store.sessions_between(Some("es"), 0, 10_000).unwrap().len(),
            1
        );
        // from inclusive, to exclusive.
        let clipped = store.sessions_between(None, 1_000, 2_000).unwrap();
        assert_eq!(clipped.len(), 1);
        assert_eq!(clipped[0].id, "s1");
    }

    #[test]
    fn a_v5_database_upgrades_to_the_head_without_losing_rows() {
        // Real installs upgrade in place; a migration that dropped existing
        // encounters would destroy capture history that only exists locally
        // until it drains.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.db");
        {
            let store = EventStore::open(&path).unwrap();
            store
                .outbox(None)
                .insert_encounter(&TokenEncounter::new("es", "gato", None))
                .unwrap();
            // Rewind to v5 so the next open replays 6 and 7.
            store
                .conn
                .execute_batch(
                    "DROP TABLE engagement_sessions;
                     ALTER TABLE token_encounters DROP COLUMN gloss;
                     PRAGMA user_version = 5;",
                )
                .unwrap();
        }

        let upgraded = EventStore::open(&path).unwrap();
        let version: i64 = upgraded
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 11);
        assert_eq!(
            upgraded.outbox(None).pending_encounters(100).unwrap().len(),
            1,
            "history survived"
        );

        upgraded
            .outbox(None)
            .insert_session(&a_session("s1", ActivityKind::Flashcard, 1_000))
            .unwrap();
        assert_eq!(
            upgraded.outbox(None).pending_sessions(100).unwrap().len(),
            1
        );
        assert!(
            column_exists(&upgraded.conn, "token_encounters", "gloss").unwrap()
        );
        assert!(column_exists(
            &upgraded.conn,
            "token_encounters",
            "hover_dwell_ms"
        )
        .unwrap());
    }

    #[test]
    fn a_v8_database_gains_the_hover_dwell_column_without_losing_rows() {
        // The dwell column is what lets Level 2 tell a deliberate lookup from
        // a twitch of the mouse. Existing rows must arrive on the far side
        // with a NULL dwell — NOT a zero — because NULL is what keeps them on
        // their original scheduling treatment.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.db");
        {
            let store = EventStore::open(&path).unwrap();
            let mut e = TokenEncounter::new("es", "nube", None);
            e.encounter_context =
                savi_core::encounter::EncounterContext::HoverGlossed;
            store.outbox(None).insert_encounter(&e).unwrap();
            store
                .conn
                .execute_batch(
                    "ALTER TABLE token_encounters DROP COLUMN hover_dwell_ms;
                     PRAGMA user_version = 8;",
                )
                .unwrap();
        }

        let upgraded = EventStore::open(&path).unwrap();
        let version: i64 = upgraded
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 11);
        let encounters =
            savi_core::vocab::EventLog::encounters(&upgraded, "es").unwrap();
        assert_eq!(encounters.len(), 1, "history survived");
        assert_eq!(
            encounters[0].hover_dwell_ms, None,
            "history claims no dwell"
        );
    }

    #[test]
    fn a_database_left_at_sv20s_version_6_still_gets_engagement_sessions() {
        // SV-20 and SV-21 both shipped a `user_version = 6` on unmerged
        // branches — SV-20's added the gloss column, SV-21's created
        // engagement_sessions. A dev machine that ran the SV-20 build sits at 6
        // WITH gloss and WITHOUT the table, so a naive `version < 7` step that
        // only added the column would strand it permanently.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.db");
        {
            let store = EventStore::open(&path).unwrap();
            store
                .outbox(None)
                .insert_encounter(&TokenEncounter::new("es", "gato", None))
                .unwrap();
            // Reconstruct exactly what SV-20's build left behind.
            store
                .conn
                .execute_batch(
                    "DROP TABLE engagement_sessions; PRAGMA user_version = 6;",
                )
                .unwrap();
        }

        let upgraded = EventStore::open(&path).unwrap();
        let version: i64 = upgraded
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 11);
        // The table is there despite step 6 having been "already applied"…
        upgraded
            .outbox(None)
            .insert_session(&a_session("s1", ActivityKind::Watch, 1_000))
            .unwrap();
        assert_eq!(
            upgraded.outbox(None).pending_sessions(100).unwrap().len(),
            1
        );
        // …and re-adding the existing gloss column didn't error.
        assert!(
            column_exists(&upgraded.conn, "token_encounters", "gloss").unwrap()
        );
        assert_eq!(
            upgraded.outbox(None).pending_encounters(100).unwrap().len(),
            1
        );
    }

    #[test]
    fn speech_stats_survive_the_store_round_trip() {
        let store = EventStore::open_in_memory().unwrap();
        let mut s = a_session("s1", ActivityKind::Watch, 1_000);
        s.speaking_ms = Some(45_000);
        s.spoken_token_count = Some(120);
        s.gloss_mode = Some(savi_core::engagement::GlossMode::Glossed);
        store.outbox(None).insert_session(&s).unwrap();

        let drained = store.outbox(None).pending_sessions(100).unwrap();
        assert_eq!(drained[0].speaking_ms, Some(45_000));
        assert_eq!(drained[0].spoken_token_count, Some(120));
        assert_eq!(
            drained[0].gloss_mode,
            Some(savi_core::engagement::GlossMode::Glossed)
        );

        // A stats-less session stays NULL, not zero — absence must survive too.
        store
            .outbox(None)
            .insert_session(&a_session("s2", ActivityKind::Flashcard, 2_000))
            .unwrap();
        let all = store.sessions_between(None, 0, 10_000).unwrap();
        let legacy = all.iter().find(|x| x.id == "s2").unwrap();
        assert_eq!(
            (
                legacy.speaking_ms,
                legacy.spoken_token_count,
                legacy.gloss_mode
            ),
            (None, None, None)
        );
    }

    #[test]
    fn a_v7_database_gains_the_speech_columns_without_losing_rows() {
        // The SV-30 measured-WPM columns arrive on installs that already hold
        // sessions; the ALTERs must preserve them (NULL stats) and new inserts
        // must carry the fields.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.db");
        {
            let store = EventStore::open(&path).unwrap();
            store
                .outbox(None)
                .insert_session(&a_session("old", ActivityKind::Watch, 1_000))
                .unwrap();
            store
                .conn
                .execute_batch(
                    "ALTER TABLE engagement_sessions DROP COLUMN speaking_ms;
                     ALTER TABLE engagement_sessions DROP COLUMN \
                      spoken_token_count;
                     ALTER TABLE engagement_sessions DROP COLUMN gloss_mode;
                     PRAGMA user_version = 7;",
                )
                .unwrap();
        }

        let upgraded = EventStore::open(&path).unwrap();
        let version: i64 = upgraded
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 11);
        let rows = upgraded.outbox(None).pending_sessions(100).unwrap();
        assert_eq!(rows.len(), 1, "history survived");
        assert_eq!(
            rows[0].speaking_ms, None,
            "pre-upgrade rows read as stat-less"
        );

        let mut s = a_session("new", ActivityKind::Relisten, 2_000);
        s.speaking_ms = Some(30_000);
        s.spoken_token_count = Some(80);
        s.gloss_mode = Some(savi_core::engagement::GlossMode::Bare);
        upgraded.outbox(None).insert_session(&s).unwrap();
        let back = upgraded.outbox(None).pending_sessions(100).unwrap();
        assert_eq!(
            back.iter().find(|x| x.id == "new").unwrap().speaking_ms,
            Some(30_000)
        );
    }
}
