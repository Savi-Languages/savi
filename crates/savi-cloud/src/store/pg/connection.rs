use super::{
    shelf, FromStr, PgConnectOptions, PgPoolOptions, PgStore, MIGRATIONS,
};

impl PgStore {
    /// A store whose pool holds at most ONE connection — for tests.
    ///
    /// The pooler's cap is on TOTAL clients across every process, and
    /// `#[tokio::test]` gives each test its own runtime, so a shared pool
    /// is not an option (its background tasks would die with the first
    /// runtime to finish). Each test therefore connects for itself, and
    /// `max_connections(5)` × N tests in parallel blows the cap: at eight
    /// tests that is forty clients against a limit of fifteen, and the
    /// tests that lose fail with errors about whatever they were doing
    /// rather than about connections.
    ///
    /// One apiece keeps the whole suite under the cap with room for a dev
    /// server alongside. Tests are sequential inside themselves, so a
    /// single connection costs them nothing.
    pub async fn connect_for_tests(database_url: &str) -> anyhow::Result<Self> {
        Self::connect_with_pool_size(database_url, 1).await
    }

    /// Supabase's pooler caps TOTAL clients (session mode: `pool_size` 15,
    /// shared across every process pointing at it). sqlx defaults to 10, so
    /// one server plus one `cargo test` run is already 20 and the pooler
    /// starts refusing connections outright:
    ///
    ///   `(EMAXCONNSESSION) max clients reached in session mode`
    ///
    /// which surfaces as unrelated 500s on whichever request loses the
    /// race. Budget ALL replicas and rollout/preview headroom together.
    /// Three connections per instance is the conservative default; explicit
    /// overrides must be validated against the deployment budget.
    pub async fn connect(database_url: &str) -> anyhow::Result<Self> {
        let max = std::env::var("SAVI_DB_MAX_CONNECTIONS")
            .unwrap_or_else(|_| "3".into())
            .parse::<u32>()
            .map_err(|_| {
                anyhow::anyhow!(
                    "SAVI_DB_MAX_CONNECTIONS must be an integer from 1 to 5"
                )
            })?;
        anyhow::ensure!(
            (1..=5).contains(&max),
            "SAVI_DB_MAX_CONNECTIONS must be from 1 to 5"
        );
        Self::connect_with_pool_size(database_url, max).await
    }

    async fn connect_with_pool_size(
        database_url: &str,
        max_connections: u32,
    ) -> anyhow::Result<Self> {
        // Supabase's transaction-mode pooler multiplexes server backends,
        // which breaks sqlx's assumption that a prepared statement persists
        // on "its" connection. `statement_cache_capacity(0)` stops sqlx
        // from caching prepared statements, so it never relies on one still
        // existing server-side — which is what makes the per-operation
        // `DEALLOCATE ALL` (see `deallocate_all`) safe rather than a source
        // of "prepared statement does not exist" cache-staleness errors.
        let role = std::env::var("SAVI_DB_APPLICATION_NAME")
            .unwrap_or_else(|_| "savi-cloud".into());
        let name: String = role
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
            .take(60)
            .collect();
        let opts = PgConnectOptions::from_str(database_url)?
            .statement_cache_capacity(0)
            .application_name(&name);
        crate::savi_info!(
            "db_pool max_connections={} acquire_timeout_ms=30000 \
                 application={}",
            max_connections,
            name
        );
        // The pooler counts a connection sitting idle in our pool exactly
        // like a busy one, and sqlx keeps idle ones for ten minutes. A
        // burst — a full fold takes four at once — left every instance
        // holding its five long after it went quiet, so a few instances
        // and a dev server reached fifteen with almost nothing running.
        // Thirty seconds outlasts a burst and then hands them back.
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .idle_timeout(std::time::Duration::from_secs(30))
            .acquire_timeout(std::time::Duration::from_secs(30))
            .connect_with(opts)
            .await?;
        Ok(Self { pool })
    }

    pub fn start_review_shelf_backfill(&self) {
        shelf::start_backfill(self.pool.clone());
    }

    /// Apply any migrations this database has not seen.
    ///
    /// Previously every migration ran on EVERY startup. That is why each
    /// file is written idempotently — and it cost 16 DDL round trips per
    /// instance start, which locally (laptop → Supabase) is ~55 s and made
    /// the live test suite slow enough that it stopped being run. Three
    /// bugs reached production through SQL that "had a test".
    ///
    /// A ledger makes the steady state a single SELECT. On a database that
    /// predates the ledger the table is empty, so everything re-runs once —
    /// harmless, because they are all idempotent — and is recorded.
    ///
    /// Concurrency: Cloud Run can start several instances at once, and
    /// concurrent DDL on the same objects serializes on ACCESS EXCLUSIVE
    /// locks at best and deadlocks at worst. A session-level advisory lock
    /// makes one instance migrate while the others wait, then find nothing
    /// to do. The constant is arbitrary but must never change.
    pub async fn migrate(&self) -> anyhow::Result<()> {
        use sqlx::Executor;
        use std::time::Duration;
        use tokio::time::{sleep, Instant};

        // "SAVI MIGR" + version
        const MIGRATION_LOCK: i64 = 0x5A56_4D49_4752_0001;

        let mut conn = self.pool.acquire().await?;
        // A blocking lock holds a snapshot that CREATE INDEX CONCURRENTLY
        // may need to drain. Finish each attempt in its own transaction.
        let until = Instant::now() + Duration::from_secs(120);
        while !sqlx::query_scalar::<_, bool>("SELECT pg_try_advisory_lock($1)")
            .bind(MIGRATION_LOCK)
            .persistent(false)
            .fetch_one(&mut *conn)
            .await?
        {
            anyhow::ensure!(
                Instant::now() < until,
                "timed out waiting for the migration lock"
            );
            sleep(Duration::from_millis(250)).await;
        }

        let result = async {
            // Executor returns a boxed Send future, including for DDL
            // batches that must use PostgreSQL's simple query protocol.
            conn.execute(sqlx::raw_sql(
                "CREATE TABLE IF NOT EXISTS schema_migrations (
                     name          TEXT PRIMARY KEY,
                     applied_at_ms BIGINT NOT NULL
                 )",
            ))
            .await?;

            let applied: std::collections::HashSet<String> =
                sqlx::query_scalar::<_, String>(
                    "SELECT name FROM \
                     schema_migrations",
                )
                .fetch_all(&mut *conn)
                .await?
                .into_iter()
                .collect();

            for (name, sql) in super::MIGRATIONS {
                if applied.contains(*name) {
                    continue;
                }
                const ONLINE_INDEX: &str =
                    "CREATE INDEX CONCURRENTLY IF NOT EXISTS ";
                if let Some(ddl) = sql.strip_prefix(ONLINE_INDEX) {
                    // An interrupted build can leave an invalid index.
                    // IF NOT EXISTS alone would mark it as complete.
                    let index = ddl
                        .split_whitespace()
                        .next()
                        .expect("index name in embedded migration");
                    let invalid: bool = sqlx::query_scalar(
                        "SELECT EXISTS (SELECT 1 FROM pg_index
                         WHERE indexrelid=to_regclass($1)
                         AND NOT indisvalid)",
                    )
                    .bind(index)
                    .fetch_one(&mut *conn)
                    .await?;
                    if invalid {
                        conn.execute(sqlx::raw_sql(&format!(
                            "DROP INDEX CONCURRENTLY {index}"
                        )))
                        .await?;
                    }
                }
                conn.execute(sqlx::raw_sql(sql)).await.map_err(|e| {
                    anyhow::anyhow!(
                        "migration {name} failed: \
                         {e}"
                    )
                })?;
                // Recorded only after it succeeded, so a failure part-way
                // through leaves it un-recorded and it is retried next
                // start rather than silently skipped.
                sqlx::query(
                    "INSERT INTO schema_migrations (name, applied_at_ms) \
                     VALUES ($1, $2)
                     ON CONFLICT (name) DO NOTHING",
                )
                .bind(*name)
                .bind(savi_core::event::now_ms())
                .execute(&mut *conn)
                .await?;
            }
            Ok::<(), anyhow::Error>(())
        }
        .await;

        // Released explicitly rather than on connection drop, so a pooled
        // connection never carries the lock back into the pool.
        sqlx::query("SELECT pg_advisory_unlock($1)")
            .bind(MIGRATION_LOCK)
            .execute(&mut *conn)
            .await?;
        result
    }

    /// Drop any prepared statements left on the connection's backend.
    /// Supabase's transaction pooler multiplexes server backends, so sqlx's
    /// named prepared statements leak across runs and collide ("sqlx_s_N
    /// already exists"). `DEALLOCATE ALL` runs over the SIMPLE protocol (no
    /// Parse, so it can't itself collide) and wipes the slate. Called at
    /// the start of each operation; the pool hands sequential calls the
    /// same (MRU) connection, so the just-cleared backend carries into the
    /// queries that follow.
    pub(super) async fn deallocate_all(&self) -> anyhow::Result<()> {
        sqlx::raw_sql("DEALLOCATE ALL").execute(&self.pool).await?;
        Ok(())
    }
}
