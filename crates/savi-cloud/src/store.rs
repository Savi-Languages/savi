//! The cloud's source-of-truth store.
//!
//! The event log is append-only and idempotent on the client UUID; a
//! monotonic server `seq` orders the pull stream. Derived state is never
//! stored here — it is recomputed from these events via savi-core, so this
//! trait only stores and serves raw events.
//!
//! Two implementations behind one trait:
//! - [`InMemoryStore`] — tests and local dev; no database.
//! - `PgStore` (feature `postgres`) — Supabase Postgres for deployment.

use std::collections::HashSet;
use std::sync::Mutex;

use async_trait::async_trait;
use savi_core::encounter::{LearningAction, TokenEncounter};
use savi_core::sync::{EventBatch, PulledEvents, PushResponse, Seq};

/// Raw streams for one user + language, for Level-2 projection.
pub type Streams = (Vec<TokenEncounter>, Vec<LearningAction>);

#[async_trait]
pub trait Store: Send + Sync {
    /// Ingest a batch for a user. Idempotent on the client UUID; assigns a
    /// monotonic server `seq` to each newly stored row.
    async fn ingest(&self, user_id: &str, batch: EventBatch) -> anyhow::Result<PushResponse>;

    /// Events for a user with `seq > since`, ordered by `seq`.
    async fn pull(&self, user_id: &str, since: i64) -> anyhow::Result<PulledEvents>;

    /// Raw encounter + action streams for one user + language.
    async fn streams(&self, user_id: &str, lang: &str) -> anyhow::Result<Streams>;
}

// ── In-memory store ─────────────────────────────────────────────────────────

#[derive(Default)]
struct Inner {
    seq: i64,
    encounters: Vec<(String, i64, TokenEncounter)>,
    actions: Vec<(String, i64, LearningAction)>,
    seen: HashSet<String>,
}

/// In-memory event log — the FakeCloud semantics, production-shaped: monotonic
/// `seq`, UUID dedup, per-user isolation. Used by the test suite and as a
/// zero-dependency local backend.
#[derive(Default)]
pub struct InMemoryStore {
    inner: Mutex<Inner>,
}

#[async_trait]
impl Store for InMemoryStore {
    async fn ingest(&self, user_id: &str, batch: EventBatch) -> anyhow::Result<PushResponse> {
        let mut inner = self.inner.lock().unwrap();
        let mut stored = 0;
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
                inner.seq += 1;
                let seq = inner.seq;
                inner.actions.push((user_id.to_string(), seq, a));
                stored += 1;
            }
        }
        Ok(PushResponse { stored, max_seq: inner.seq })
    }

    async fn pull(&self, user_id: &str, since: i64) -> anyhow::Result<PulledEvents> {
        let inner = self.inner.lock().unwrap();
        let encounters: Vec<Seq<TokenEncounter>> = inner
            .encounters
            .iter()
            .filter(|(u, s, _)| u == user_id && *s > since)
            .map(|(_, s, e)| Seq { seq: *s, event: e.clone() })
            .collect();
        let actions: Vec<Seq<LearningAction>> = inner
            .actions
            .iter()
            .filter(|(u, s, _)| u == user_id && *s > since)
            .map(|(_, s, a)| Seq { seq: *s, event: a.clone() })
            .collect();
        let cursor = encounters
            .iter()
            .map(|s| s.seq)
            .chain(actions.iter().map(|s| s.seq))
            .max()
            .unwrap_or(since);
        Ok(PulledEvents { encounters, actions, cursor })
    }

    async fn streams(&self, user_id: &str, lang: &str) -> anyhow::Result<Streams> {
        let inner = self.inner.lock().unwrap();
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
        Ok((encs, acts))
    }
}

// ── Postgres store (deployment) ─────────────────────────────────────────────

#[cfg(feature = "postgres")]
pub use pg::PgStore;

#[cfg(feature = "postgres")]
mod pg {
    use super::*;
    use savi_core::encounter::ActionKind;
    use sqlx::postgres::{PgConnectOptions, PgPool, PgRow};
    use sqlx::Row;
    use std::str::FromStr;

    /// Supabase Postgres backend. A single `events_seq` sequence stamps both
    /// tables so the pull stream is globally ordered. Idempotency is the
    /// `id` primary key + `ON CONFLICT DO NOTHING`.
    pub struct PgStore {
        pool: PgPool,
    }

    impl PgStore {
        pub async fn connect(database_url: &str) -> anyhow::Result<Self> {
            // Supabase's transaction-mode pooler multiplexes server backends,
            // which breaks sqlx's assumption that a prepared statement persists
            // on "its" connection. `statement_cache_capacity(0)` stops sqlx from
            // caching prepared statements, so it never relies on one still
            // existing server-side — which is what makes the per-operation
            // `DEALLOCATE ALL` (see `deallocate_all`) safe rather than a source
            // of "prepared statement does not exist" cache-staleness errors.
            let opts = PgConnectOptions::from_str(database_url)?.statement_cache_capacity(0);
            let pool = PgPool::connect_with(opts).await?;
            Ok(Self { pool })
        }

        /// Apply the embedded schema. Idempotent (`IF NOT EXISTS`).
        pub async fn migrate(&self) -> anyhow::Result<()> {
            sqlx::raw_sql(include_str!("../migrations/0001_init.sql"))
                .execute(&self.pool)
                .await?;
            Ok(())
        }

        /// Drop any prepared statements left on the connection's backend.
        /// Supabase's transaction pooler multiplexes server backends, so sqlx's
        /// named prepared statements leak across runs and collide ("sqlx_s_N
        /// already exists"). `DEALLOCATE ALL` runs over the SIMPLE protocol (no
        /// Parse, so it can't itself collide) and wipes the slate. Called at the
        /// start of each operation; the pool hands sequential calls the same
        /// (MRU) connection, so the just-cleared backend carries into the
        /// queries that follow.
        async fn deallocate_all(&self) -> anyhow::Result<()> {
            sqlx::raw_sql("DEALLOCATE ALL").execute(&self.pool).await?;
            Ok(())
        }
    }

    fn row_to_encounter(row: &PgRow) -> TokenEncounter {
        TokenEncounter {
            id: row.get("id"),
            lang: row.get("lang"),
            surface: row.get("surface"),
            reading: row.get("reading"),
            pos: row.get("pos"),
            source: row.get("source"),
            occurred_at_ms: row.get("occurred_at_ms"),
            created_at_ms: row.get("created_at_ms"),
        }
    }

    fn row_to_action(row: &PgRow) -> LearningAction {
        let kind: String = row.get("kind");
        LearningAction {
            id: row.get("id"),
            kind: ActionKind::parse(&kind).unwrap_or(ActionKind::Flagged),
            lang: row.get("lang"),
            lemma: row.get("lemma"),
            pos: row.get("pos"),
            source: row.get("source"),
            interval_days: row.get("interval_days"),
            occurred_at_ms: row.get("occurred_at_ms"),
            created_at_ms: row.get("created_at_ms"),
        }
    }

    #[async_trait]
    impl Store for PgStore {
        async fn ingest(&self, user_id: &str, batch: EventBatch) -> anyhow::Result<PushResponse> {
            self.deallocate_all().await?;
            let mut tx = self.pool.begin().await?;
            let mut stored = 0usize;
            for e in &batch.encounters {
                let res = sqlx::query(
                    "INSERT INTO token_encounters
                       (id, user_id, lang, surface, reading, pos, source, occurred_at_ms, created_at_ms)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&e.id)
                .bind(user_id)
                .bind(&e.lang)
                .bind(&e.surface)
                .bind(&e.reading)
                .bind(&e.pos)
                .bind(&e.source)
                .bind(e.occurred_at_ms)
                .bind(e.created_at_ms)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
            }
            for a in &batch.actions {
                let res = sqlx::query(
                    "INSERT INTO learning_actions
                       (id, user_id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(&a.id)
                .bind(user_id)
                .bind(a.kind.as_str())
                .bind(&a.lang)
                .bind(&a.lemma)
                .bind(&a.pos)
                .bind(&a.source)
                .bind(a.interval_days)
                .bind(a.occurred_at_ms)
                .bind(a.created_at_ms)
                .execute(&mut *tx)
                .await?;
                stored += res.rows_affected() as usize;
            }
            let max_seq: i64 = sqlx::query_scalar(
                "SELECT COALESCE(last_value, 0) FROM events_seq",
            )
            .fetch_one(&mut *tx)
            .await
            .unwrap_or(0);
            tx.commit().await?;
            Ok(PushResponse { stored, max_seq })
        }

        async fn pull(&self, user_id: &str, since: i64) -> anyhow::Result<PulledEvents> {
            self.deallocate_all().await?;
            let enc_rows = sqlx::query(
                "SELECT id, lang, surface, reading, pos, source, occurred_at_ms, created_at_ms, seq
                 FROM token_encounters WHERE user_id = $1 AND seq > $2 ORDER BY seq ASC",
            )
            .bind(user_id)
            .bind(since)
            .fetch_all(&self.pool)
            .await?;
            let act_rows = sqlx::query(
                "SELECT id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms, seq
                 FROM learning_actions WHERE user_id = $1 AND seq > $2 ORDER BY seq ASC",
            )
            .bind(user_id)
            .bind(since)
            .fetch_all(&self.pool)
            .await?;

            let encounters: Vec<Seq<TokenEncounter>> = enc_rows
                .iter()
                .map(|r| Seq { seq: r.get("seq"), event: row_to_encounter(r) })
                .collect();
            let actions: Vec<Seq<LearningAction>> = act_rows
                .iter()
                .map(|r| Seq { seq: r.get("seq"), event: row_to_action(r) })
                .collect();
            let cursor = encounters
                .iter()
                .map(|s| s.seq)
                .chain(actions.iter().map(|s| s.seq))
                .max()
                .unwrap_or(since);
            Ok(PulledEvents { encounters, actions, cursor })
        }

        async fn streams(&self, user_id: &str, lang: &str) -> anyhow::Result<Streams> {
            self.deallocate_all().await?;
            let enc_rows = sqlx::query(
                "SELECT id, lang, surface, reading, pos, source, occurred_at_ms, created_at_ms
                 FROM token_encounters WHERE user_id = $1 AND lang = $2 ORDER BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            let act_rows = sqlx::query(
                "SELECT id, kind, lang, lemma, pos, source, interval_days, occurred_at_ms, created_at_ms
                 FROM learning_actions WHERE user_id = $1 AND lang = $2 ORDER BY occurred_at_ms ASC",
            )
            .bind(user_id)
            .bind(lang)
            .fetch_all(&self.pool)
            .await?;
            Ok((
                enc_rows.iter().map(row_to_encounter).collect(),
                act_rows.iter().map(row_to_action).collect(),
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn ingest_is_idempotent_and_assigns_monotonic_seq() {
        let store = InMemoryStore::default();
        let e = TokenEncounter::new("ja", "黙秘", None);
        let batch = EventBatch { encounters: vec![e.clone()], actions: vec![] };

        let r1 = store.ingest("u1", batch.clone()).await.unwrap();
        assert_eq!(r1.stored, 1);
        // Replay: dedup, nothing new stored, seq unchanged.
        let r2 = store.ingest("u1", batch).await.unwrap();
        assert_eq!(r2.stored, 0);
        assert_eq!(r1.max_seq, r2.max_seq);
    }

    #[tokio::test]
    async fn pull_is_per_user_and_cursor_advances() {
        let store = InMemoryStore::default();
        store
            .ingest("u1", EventBatch { encounters: vec![TokenEncounter::new("ja", "黙秘", None)], actions: vec![] })
            .await
            .unwrap();
        store
            .ingest("u2", EventBatch { encounters: vec![TokenEncounter::new("ja", "容疑者", None)], actions: vec![] })
            .await
            .unwrap();

        let pulled = store.pull("u1", 0).await.unwrap();
        assert_eq!(pulled.encounters.len(), 1, "u1 must not see u2's events");
        assert_eq!(pulled.encounters[0].event.surface, "黙秘");
        // Re-pull from the cursor: nothing new.
        let again = store.pull("u1", pulled.cursor).await.unwrap();
        assert!(again.encounters.is_empty());
        assert_eq!(again.cursor, pulled.cursor);
    }
}
