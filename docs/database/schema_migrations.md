# schema_migrations

Postgres-only ledger of applied Savi Cloud migrations. The
[migration runner](../../crates/savi-cloud/src/store/pg/connection.rs)
creates the table before applying the embedded
[migration list](../../crates/savi-cloud/src/store/migrations.rs). The SQL
files live in [the cloud migrations directory](../../crates/savi-cloud/migrations/).

| Column | Type | Constraint | Meaning |
|---|---|---|---|
| `name` | TEXT | Primary key | Full migration filename in the embedded list. |
| `applied_at_ms` | BIGINT | Required | When successful execution was recorded, in Unix epoch milliseconds. |

The runner holds a Postgres advisory lock on one connection, skips filenames
already in the ledger, and records each new migration after its SQL
succeeds. A failure leaves the filename unrecorded, so the next startup retries
it. When an online index build leaves an invalid index, the runner drops that
index concurrently before retrying the migration.

The [migration tests](../../crates/savi-cloud/src/store/tests.rs) check
that every SQL file is embedded in order. The
[Postgres startup test](../../crates/savi-cloud/src/store/pg/tests.rs) checks
that concurrent startup creates and populates the ledger under the lock.
