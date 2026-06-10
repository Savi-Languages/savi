use std::path::Path;

use rusqlite::{params, Connection};

use crate::event::LearningEvent;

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
}
