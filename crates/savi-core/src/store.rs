use std::path::Path;

use rusqlite::{params, Connection};

use crate::encounter::{ActionKind, LearningAction, TokenEncounter};
use crate::event::LearningEvent;
use crate::vocab::{
    classify, Bucket, BucketReport, LemmaSummary, WordEvent, GRADUATION_EXPOSURE_DAYS,
    MATURE_INTERVAL_DAYS,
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

    fn migrate(conn: &Connection) -> rusqlite::Result<()> {
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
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
            // encounters (Level 1, lemmatized only at Level 2) and deliberate
            // lemma-resolved actions become separate source streams. Outbox
            // columns mirror the older tables; `sync_state` holds the pull
            // cursor (highest server `seq` already pulled).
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

                CREATE TABLE IF NOT EXISTS sync_state (
                    id              INTEGER PRIMARY KEY CHECK (id = 1),
                    last_pulled_seq INTEGER NOT NULL DEFAULT 0
                );
                INSERT OR IGNORE INTO sync_state (id, last_pulled_seq) VALUES (1, 0);
                PRAGMA user_version = 3;",
            )?;
        }
        Ok(())
    }

    pub fn insert(&self, ev: &LearningEvent) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO events (id, kind, source_app, lang, text, heard_at_ms, created_at_ms)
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
    pub fn pending_for_sync(&self, limit: u32) -> rusqlite::Result<Vec<LearningEvent>> {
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
                 (id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms)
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

    // ── New model: token encounters (Level 1) + learning actions ─────────

    /// Idempotent on `id`: replaying a synced/pulled encounter is a no-op.
    pub fn insert_encounter(&self, e: &TokenEncounter) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO token_encounters
                 (id, lang, surface, reading, pos, source, occurred_at_ms, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                e.id,
                e.lang,
                e.surface,
                e.reading,
                e.pos,
                e.source,
                e.occurred_at_ms,
                e.created_at_ms
            ],
        )?;
        Ok(())
    }

    /// Idempotent on `id`: replaying a synced/pulled action is a no-op.
    pub fn insert_action(&self, a: &LearningAction) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO learning_actions
                 (id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                a.id,
                a.kind.as_str(),
                a.lang,
                a.lemma,
                a.pos,
                a.source,
                a.interval_days,
                a.occurred_at_ms,
                a.created_at_ms
            ],
        )?;
        Ok(())
    }

    // ── Sync: outbox drain + pull cursor ─────────────────────────────────

    /// Outbox read: encounters not yet pushed to the cloud, oldest first.
    pub fn pending_encounters(&self, limit: u32) -> rusqlite::Result<Vec<TokenEncounter>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, lang, surface, reading, pos, source, occurred_at_ms, created_at_ms
             FROM token_encounters
             WHERE sync_status = 'pending'
             ORDER BY created_at_ms ASC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit], row_to_encounter)?;
        rows.collect()
    }

    /// Outbox read: actions not yet pushed to the cloud, oldest first.
    pub fn pending_actions(&self, limit: u32) -> rusqlite::Result<Vec<LearningAction>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms
             FROM learning_actions
             WHERE sync_status = 'pending'
             ORDER BY created_at_ms ASC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit], row_to_action)?;
        rows.collect()
    }

    /// Mark encounters as pushed (cloud acknowledged). Idempotent.
    pub fn mark_encounters_synced(&self, ids: &[String]) -> rusqlite::Result<()> {
        let now = crate::event::now_ms();
        let mut stmt = self.conn.prepare(
            "UPDATE token_encounters SET sync_status = 'synced', synced_at_ms = ?2 WHERE id = ?1",
        )?;
        for id in ids {
            stmt.execute(params![id, now])?;
        }
        Ok(())
    }

    /// Mark actions as pushed (cloud acknowledged). Idempotent.
    pub fn mark_actions_synced(&self, ids: &[String]) -> rusqlite::Result<()> {
        let now = crate::event::now_ms();
        let mut stmt = self.conn.prepare(
            "UPDATE learning_actions SET sync_status = 'synced', synced_at_ms = ?2 WHERE id = ?1",
        )?;
        for id in ids {
            stmt.execute(params![id, now])?;
        }
        Ok(())
    }

    /// Highest server `seq` already pulled (the pull cursor); 0 before any pull.
    pub fn last_pulled_seq(&self) -> rusqlite::Result<i64> {
        self.conn
            .query_row("SELECT last_pulled_seq FROM sync_state WHERE id = 1", [], |r| r.get(0))
    }

    /// Advance the pull cursor; never moves it backward.
    pub fn set_last_pulled_seq(&self, seq: i64) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE sync_state SET last_pulled_seq = MAX(last_pulled_seq, ?1) WHERE id = 1",
            [seq],
        )?;
        Ok(())
    }

    pub fn count_word_events(&self, lang: &str, lemma: &str) -> rusqlite::Result<u64> {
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
    pub fn bucket_of(&self, lang: &str, lemma: &str) -> rusqlite::Result<Option<Bucket>> {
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
                COUNT(CASE WHEN kind IN ('heard', 'read') THEN 1 END) AS exposures,
                COUNT(DISTINCT CASE WHEN kind IN ('heard', 'read')
                    THEN date(occurred_at_ms / 1000, 'unixepoch') END) AS exposure_days,
                MAX(occurred_at_ms) AS last_seen
             FROM word_events
             WHERE lang = ?1
             GROUP BY lemma
             ORDER BY last_seen DESC",
        )?;

        let mut report = BucketReport { new: Vec::new(), word_box: Vec::new() };
        let rows = stmt.query_map(params![lang, MATURE_INTERVAL_DAYS], |row| {
            let lemma: String = row.get(0)?;
            let known_at: Option<i64> = row.get(1)?;
            let box_at: Option<i64> = row.get(2)?;
            let exposures: i64 = row.get(3)?;
            let exposure_days: i64 = row.get(4)?;
            let last_seen_ms: i64 = row.get(5)?;
            Ok((lemma, known_at, box_at, exposures as u64, exposure_days as u64, last_seen_ms))
        })?;

        for row in rows {
            let (lemma, known_at, box_at, exposures, exposure_days, last_seen_ms) = row?;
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

/// Column order: `id, lang, surface, reading, pos, source, occurred_at_ms,
/// created_at_ms`. Every encounter SELECT must project these in order.
fn row_to_encounter(row: &rusqlite::Row) -> rusqlite::Result<TokenEncounter> {
    Ok(TokenEncounter {
        id: row.get(0)?,
        lang: row.get(1)?,
        surface: row.get(2)?,
        reading: row.get(3)?,
        pos: row.get(4)?,
        source: row.get(5)?,
        occurred_at_ms: row.get(6)?,
        created_at_ms: row.get(7)?,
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
impl crate::vocab::EventLog for EventStore {
    type Error = rusqlite::Error;

    fn encounters(&self, lang: &str) -> rusqlite::Result<Vec<TokenEncounter>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, lang, surface, reading, pos, source, occurred_at_ms, created_at_ms
             FROM token_encounters
             WHERE lang = ?1
             ORDER BY occurred_at_ms ASC",
        )?;
        let rows = stmt.query_map([lang], row_to_encounter)?;
        rows.collect()
    }

    fn actions(&self, lang: &str) -> rusqlite::Result<Vec<LearningAction>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms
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
        let mut ev = WordEvent::heard(lang, lemma, Some("episode:e1:line:1".into()));
        ev.occurred_at_ms = at_ms;
        ev
    }

    fn flagged_at(lang: &str, lemma: &str, at_ms: i64) -> WordEvent {
        let mut ev = WordEvent::flagged(lang, lemma, Some("episode:e1:line:2".into()));
        ev.occurred_at_ms = at_ms;
        ev
    }

    fn seed_at(lang: &str, lemma: &str, interval: i64, at_ms: i64) -> WordEvent {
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
        store.insert_word_event(&heard_at("ja", "黙秘", 1000)).unwrap();
        assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::New));
    }

    #[test]
    fn second_exposure_moves_to_word_box() {
        let store = EventStore::open_in_memory().unwrap();
        store.insert_word_event(&heard_at("ja", "黙秘", 1000)).unwrap();
        store.insert_word_event(&heard_at("ja", "黙秘", 2000)).unwrap();
        assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::WordBox));
    }

    #[test]
    fn flagged_on_first_encounter_goes_straight_to_word_box() {
        let store = EventStore::open_in_memory().unwrap();
        store.insert_word_event(&flagged_at("ja", "容疑者", 1000)).unwrap();
        assert_eq!(store.bucket_of("ja", "容疑者").unwrap(), Some(Bucket::WordBox));
    }

    #[test]
    fn mature_anki_seed_is_known_young_is_word_box() {
        let store = EventStore::open_in_memory().unwrap();
        store
            .insert_word_event(&seed_at("ja", "承認", MATURE_INTERVAL_DAYS, 1000))
            .unwrap();
        store
            .insert_word_event(&seed_at("ja", "弊社", MATURE_INTERVAL_DAYS - 1, 1000))
            .unwrap();
        assert_eq!(store.bucket_of("ja", "承認").unwrap(), Some(Bucket::Known));
        assert_eq!(store.bucket_of("ja", "弊社").unwrap(), Some(Bucket::WordBox));
    }

    #[test]
    fn marked_known_wins_over_older_flag_and_later_flag_redemotes() {
        let store = EventStore::open_in_memory().unwrap();
        store.insert_word_event(&flagged_at("ja", "取締役", 1000)).unwrap();
        store.insert_word_event(&marked_known_at("ja", "取締役", 2000)).unwrap();
        assert_eq!(store.bucket_of("ja", "取締役").unwrap(), Some(Bucket::Known));

        // The user flags it again later — their latest signal wins.
        store.insert_word_event(&flagged_at("ja", "取締役", 3000)).unwrap();
        assert_eq!(store.bucket_of("ja", "取締役").unwrap(), Some(Bucket::WordBox));
    }

    #[test]
    fn exposures_after_known_do_not_demote() {
        let store = EventStore::open_in_memory().unwrap();
        store.insert_word_event(&marked_known_at("ja", "続ける", 1000)).unwrap();
        for t in 0..10 {
            store
                .insert_word_event(&heard_at("ja", "続ける", 2000 + t))
                .unwrap();
        }
        assert_eq!(store.bucket_of("ja", "続ける").unwrap(), Some(Bucket::Known));
    }

    #[test]
    fn anki_reimport_maturation_flows_to_known() {
        let store = EventStore::open_in_memory().unwrap();
        store.insert_word_event(&seed_at("ja", "黙秘", 5, 1000)).unwrap();
        assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::WordBox));

        // Re-import a month later: the card matured.
        store
            .insert_word_event(&seed_at("ja", "黙秘", MATURE_INTERVAL_DAYS + 10, 2000))
            .unwrap();
        assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::Known));
    }

    #[test]
    fn bucket_report_partitions_and_excludes_known() {
        let store = EventStore::open_in_memory().unwrap();
        // New: one exposure.
        store.insert_word_event(&heard_at("ja", "黙秘", 1000)).unwrap();
        // WordBox: two exposures.
        store.insert_word_event(&heard_at("ja", "容疑者", 1000)).unwrap();
        store.insert_word_event(&heard_at("ja", "容疑者", 5000)).unwrap();
        // Known: must not appear.
        store.insert_word_event(&marked_known_at("ja", "承認", 1000)).unwrap();
        store.insert_word_event(&heard_at("ja", "承認", 2000)).unwrap();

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
        store.insert_word_event(&heard_at("ja", "黙秘", 1000)).unwrap();
        store.insert_word_event(&heard_at("es", "sospechoso", 9000)).unwrap();
        // Two new ja lemmas, later one first.
        store.insert_word_event(&heard_at("ja", "弊社", 8000)).unwrap();

        let report = store.bucket_report("ja").unwrap();
        let lemmas: Vec<&str> = report.new.iter().map(|s| s.lemma.as_str()).collect();
        assert_eq!(lemmas, vec!["弊社", "黙秘"]);
        assert!(report.word_box.is_empty());
    }

    #[test]
    fn flagged_only_lemma_reports_zero_exposures_with_flag_time_as_last_seen() {
        let store = EventStore::open_in_memory().unwrap();
        store.insert_word_event(&flagged_at("ja", "黙秘", 4000)).unwrap();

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
                .insert_word_event(&heard_at("ja", "黙秘", day * DAY_MS + 3_600_000))
                .unwrap();
        }

        let report = store.bucket_report("ja").unwrap();
        assert_eq!(report.word_box.len(), 1);
        let entry = &report.word_box[0];
        assert_eq!(entry.exposure_days, GRADUATION_EXPOSURE_DAYS);
        assert!(entry.graduation_candidate);
        // Candidacy never auto-graduates: bucket stays WordBox until the
        // user's one-tap confirm writes marked_known.
        assert_eq!(store.bucket_of("ja", "黙秘").unwrap(), Some(Bucket::WordBox));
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
        assert_eq!(report.word_box[0].exposure_days, GRADUATION_EXPOSURE_DAYS - 1);
    }

    // ── New model: encounters + actions through the EventLog seam ─────────

    fn enc_at(lang: &str, surface: &str, at_ms: i64) -> TokenEncounter {
        let mut e = TokenEncounter::new(lang, surface, Some("episode:e1:line:1".into()));
        e.occurred_at_ms = at_ms;
        e
    }

    #[test]
    fn insert_encounter_is_idempotent_on_id() {
        let store = EventStore::open_in_memory().unwrap();
        let e = enc_at("ja", "黙秘", 1000);
        store.insert_encounter(&e).unwrap();
        store.insert_encounter(&e).unwrap(); // replay must be a no-op
        let encs = crate::vocab::EventLog::encounters(&store, "ja").unwrap();
        assert_eq!(encs.len(), 1);
        assert_eq!(encs[0].surface, "黙秘");
    }

    #[test]
    fn report_through_eventlog_partitions_and_excludes_known() {
        let store = EventStore::open_in_memory().unwrap();
        // New: one exposure.
        store.insert_encounter(&enc_at("ja", "黙秘", 1000)).unwrap();
        // WordBox: two exposures.
        store.insert_encounter(&enc_at("ja", "容疑者", 1000)).unwrap();
        store.insert_encounter(&enc_at("ja", "容疑者", 5000)).unwrap();
        // Known via marked-known action: must not appear.
        let mut k = LearningAction::marked_known("ja", "承認");
        k.occurred_at_ms = 1000;
        store.insert_action(&k).unwrap();
        store.insert_encounter(&enc_at("ja", "承認", 2000)).unwrap();

        // Identity lemmatizer (surface == lemma) keeps the test analyzer-free.
        let report = crate::vocab::report(&store, "ja", |e| Some(e.surface.clone())).unwrap();
        assert_eq!(
            report.new.iter().map(|s| s.lemma.as_str()).collect::<Vec<_>>(),
            vec!["黙秘"]
        );
        assert_eq!(
            report.word_box.iter().map(|s| s.lemma.as_str()).collect::<Vec<_>>(),
            vec!["容疑者"]
        );
    }

    #[test]
    fn actions_round_trip_through_eventlog_preserve_kind() {
        let store = EventStore::open_in_memory().unwrap();
        let seed = LearningAction::anki_seed("ja", "黙秘", 30, "Mining");
        store.insert_action(&seed).unwrap();
        let got = crate::vocab::EventLog::actions(&store, "ja").unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, ActionKind::AnkiSeed);
        assert_eq!(got[0].interval_days, Some(30));
    }

    // ── Sync: outbox drain, cursor, and two-device convergence ───────────

    #[test]
    fn pending_drains_and_mark_synced_clears_the_outbox() {
        let store = EventStore::open_in_memory().unwrap();
        store.insert_encounter(&TokenEncounter::new("ja", "黙秘", None)).unwrap();
        store.insert_action(&LearningAction::flagged("ja", "容疑者", None)).unwrap();

        let pe = store.pending_encounters(100).unwrap();
        let pa = store.pending_actions(100).unwrap();
        assert_eq!((pe.len(), pa.len()), (1, 1));

        store.mark_encounters_synced(&pe.iter().map(|e| e.id.clone()).collect::<Vec<_>>()).unwrap();
        store.mark_actions_synced(&pa.iter().map(|a| a.id.clone()).collect::<Vec<_>>()).unwrap();
        assert!(store.pending_encounters(100).unwrap().is_empty());
        assert!(store.pending_actions(100).unwrap().is_empty());
    }

    #[test]
    fn pull_cursor_advances_and_never_regresses() {
        let store = EventStore::open_in_memory().unwrap();
        assert_eq!(store.last_pulled_seq().unwrap(), 0);
        store.set_last_pulled_seq(10).unwrap();
        store.set_last_pulled_seq(5).unwrap(); // a stale page must not rewind
        assert_eq!(store.last_pulled_seq().unwrap(), 10);
        store.set_last_pulled_seq(12).unwrap();
        assert_eq!(store.last_pulled_seq().unwrap(), 12);
    }

    /// A trivial stand-in for the cloud: assigns a monotonic `seq` on push
    /// (UUID-deduped) and serves a pull since a cursor — the real
    /// POST /events + GET /events?since semantics, so the protocol can be
    /// proven without HTTP or Postgres.
    #[derive(Default)]
    struct FakeCloud {
        seq: i64,
        encounters: Vec<(i64, TokenEncounter)>,
        actions: Vec<(i64, LearningAction)>,
        seen: std::collections::HashSet<String>,
    }

    impl FakeCloud {
        fn push(&mut self, batch: crate::sync::EventBatch) {
            for e in batch.encounters {
                if self.seen.insert(e.id.clone()) {
                    self.seq += 1;
                    self.encounters.push((self.seq, e));
                }
            }
            for a in batch.actions {
                if self.seen.insert(a.id.clone()) {
                    self.seq += 1;
                    self.actions.push((self.seq, a));
                }
            }
        }

        fn pull(&self, since: i64) -> (Vec<(i64, TokenEncounter)>, Vec<(i64, LearningAction)>, i64) {
            let encs: Vec<_> =
                self.encounters.iter().filter(|(s, _)| *s > since).cloned().collect();
            let acts: Vec<_> = self.actions.iter().filter(|(s, _)| *s > since).cloned().collect();
            let max = encs
                .iter()
                .map(|(s, _)| *s)
                .chain(acts.iter().map(|(s, _)| *s))
                .max()
                .unwrap_or(since);
            (encs, acts, max)
        }
    }

    /// One sync cycle for a device: drain the outbox up, then pull everything
    /// new down (idempotent merge), advancing the cursor.
    fn sync(store: &EventStore, cloud: &mut FakeCloud) {
        let encs = store.pending_encounters(1000).unwrap();
        let acts = store.pending_actions(1000).unwrap();
        let enc_ids: Vec<String> = encs.iter().map(|e| e.id.clone()).collect();
        let act_ids: Vec<String> = acts.iter().map(|a| a.id.clone()).collect();
        cloud.push(crate::sync::EventBatch { encounters: encs, actions: acts });
        store.mark_encounters_synced(&enc_ids).unwrap();
        store.mark_actions_synced(&act_ids).unwrap();

        let (pe, pa, cursor) = cloud.pull(store.last_pulled_seq().unwrap());
        for (_, e) in pe {
            store.insert_encounter(&e).unwrap();
        }
        for (_, a) in pa {
            store.insert_action(&a).unwrap();
        }
        store.set_last_pulled_seq(cursor).unwrap();
    }

    #[test]
    fn two_devices_converge_to_the_same_report() {
        let a = EventStore::open_in_memory().unwrap();
        let b = EventStore::open_in_memory().unwrap();
        let mut cloud = FakeCloud::default();

        // A heard 黙秘 twice (→ word box); B flagged 容疑者.
        a.insert_encounter(&TokenEncounter::new("ja", "黙秘", None)).unwrap();
        a.insert_encounter(&TokenEncounter::new("ja", "黙秘", None)).unwrap();
        b.insert_action(&LearningAction::flagged("ja", "容疑者", None)).unwrap();

        // Independent writers: both push, both pull, A pulls once more to see B.
        sync(&a, &mut cloud);
        sync(&b, &mut cloud);
        sync(&a, &mut cloud);

        let identity = |e: &TokenEncounter| Some(e.surface.clone());
        let ra = crate::vocab::report(&a, "ja", identity).unwrap();
        let rb = crate::vocab::report(&b, "ja", identity).unwrap();
        assert_eq!(ra, rb, "devices must converge to the same projection");

        let box_lemmas: Vec<&str> = ra.word_box.iter().map(|s| s.lemma.as_str()).collect();
        assert!(box_lemmas.contains(&"黙秘"));
        assert!(box_lemmas.contains(&"容疑者"));
    }

    #[test]
    fn replaying_a_pull_is_idempotent() {
        let a = EventStore::open_in_memory().unwrap();
        let mut cloud = FakeCloud::default();
        a.insert_encounter(&TokenEncounter::new("ja", "黙秘", None)).unwrap();
        sync(&a, &mut cloud);
        // Re-pull the same range from seq 0: dedup keeps a single row.
        let (pe, _, _) = cloud.pull(0);
        for (_, e) in pe {
            a.insert_encounter(&e).unwrap();
        }
        assert_eq!(crate::vocab::EventLog::encounters(&a, "ja").unwrap().len(), 1);
    }
}
