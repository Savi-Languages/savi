# Request and database egress controls

Implemented on the review integration branch; backend changes require the normal
merged-main deployment workflow. No schema migration or public route change.

## Client behavior

- The SDK shares concurrent settings reads and retains successful results for
  five seconds. Each consumer gets its own copy. Account, backend, transport and
  settings-write changes fence old responses and invalidate cached results.
- Network/server failures have a shared 5–30 second exponential cooldown plus
  up to 20% jitter. `Retry-After` can extend it. A 401 has a 30-second cooldown; fresh credentials clear it immediately. Errors never become successful default/consent settings.
  Consumers may schedule retries, but cannot bypass this transport-level gate.
- `api.getSettingsDiagnostics()` exposes aggregate attempt/shared/cache/suppressed
  counts without identifiers, credentials or setting contents.
- Session-object churn alone no longer reloads preferences; auth identity/token
  changes still do. Episode analysis depends on transcript content and source
  identity, not library display metadata or replacement object references.
- Same-device knowledge mutations immediately invalidate episode labels. Older
  analysis responses cannot overwrite the correction. A visible player checks
  again at most once per minute for outbox/other-device changes. Hidden players
  skip that periodic refresh and catch up when visible. There is no persistent
  cache of annotated learner state. Server-side review admission stays authoritative.

## PostgreSQL consistency

Event streams and their count are read in one short read-only REPEATABLE READ
transaction. Snapshot cursor and all five component tables are also read in one
such transaction. Transactions end before folding/assembly. This uses one
connection rather than four/five concurrent connections; benchmark network
latency before further changing the query layout.

Snapshot publication keeps its existing atomic transaction and additionally
holds a transaction advisory lock per user/language, with a five-second lock
wait limit so a blocked publisher cannot consume a connection indefinitely. A candidate cannot replace
a snapshot with a newer projection version. Within the same projection version,
event count, sequence watermark and maximum event time must all be nondecreasing.
Incomparable or older candidates return a benign `Superseded` outcome rather than
guessing or reporting a database failure. A higher projection version can change
metadata meaning, so its metadata is not compared with the previous version.
A late lower-sequence commit can advance event count while retaining max(seq).
Existing completeness and backdated-event replay guards remain in place.

`db_read` logs record query family, returned rows, elapsed milliseconds and
`data_row_bytes_estimate`: PostgreSQL DataRow framing plus raw field bytes. This
excludes other protocol messages, TLS and pooler overhead; it is not billed
Supabase egress. Rebuild logs distinguish `no_valid_snapshot`, `restore_failed`,
`event_count_mismatch`, and `out_of_order_event`.

## Connection budget and rollout

`SAVI_DB_MAX_CONNECTIONS` defaults to two and accepts 1–5. Acquisition waits at
most ten seconds. `SAVI_DB_APPLICATION_NAME` labels connections for diagnosis.
The workflow explicitly sets production pool=2, service/revision max instances=2;
preview pool=1 and revision max=1, with no traffic and no background worker.

Four nominal production connections leave capacity for overlap and operations.
Cloud Run limits are soft during surges/rollouts. Before merging the first release,
verify the current Supabase allowance and other consumers: the previous live
revision uses five connections per instance and its rollout overlap is different
from two new revisions each using two. These settings do not provide a global
connection semaphore or authorize an unmerged deployment. Previews still share
production data; mutation/load QA uses the isolated database below.

## Reproducible checks

Frontend:

```sh
NODE_OPTIONS=--no-experimental-webstorage pnpm --filter @savi/ui test --maxWorkers=2
pnpm --filter @savi/ui typecheck
```

The new PostgreSQL tests intentionally require a dedicated loopback cluster and
are ignored in general test runs; CI explicitly runs them against an ephemeral
PostgreSQL service on this port. Never substitute a production DATABASE_URL:

```sh
SAVI_EGRESS_TEST_DATABASE_URL=postgres://savi_egress@127.0.0.1:55441/postgres \
  cargo test -p savi-cloud --features postgres --test egress_consistency \
  -- --ignored --test-threads=1
```

`bounded_pool_workload` runs eight clients, forty full reads of a fixed 10,000-row
synthetic log, and reports total/p95 latency. Run separately with
`SAVI_DB_MAX_CONNECTIONS=2` and `3`. Local results establish correctness/queueing,
not production-region latency or a claimed billing percentage.

The old code failed the three consistency cases: mismatched stream/count,
mixed snapshot parts, and stale snapshot overwrite. Preserve these regression
checks when changing checkpointing, pooling or projection replay.

## Verification — October 3, 2026

- Shared UI: 128 files / 1,013 tests passed with one worker; TypeScript passed.
  Earlier parallel runs on the memory-constrained laptop hit timing failures;
  the complete constrained run passed, including ImmersionStudio and Review.
- PostgreSQL: all three new concurrency regressions failed before their fixes
  and passed afterward. The final four-test run also passed the bounded workload.
  Existing backend suites passed: API 84, PostgreSQL 11, settings 7.
- Workload: eight concurrent clients / 40 full reads / 400,000 returned event
  rows. Pool 2: 6,513 ms total, 2,280 ms p95. Pool 3: 3,242 ms total, 1,163 ms
  p95. These were sequential runs on a busy laptop, not a controlled production
  capacity comparison. Two is a conservative connection-budget choice; neither
  an optimal latency claim nor a substitute for region/rollout measurements.
- Mobile web assets build successfully. Physical phone and installed desktop
  verification remain separate delivery gates. No backend changes are live.

Local evidence is retained in `.test-runtime/egress/` (ignored). No learner
records or production database rows were changed for these tests.

A rollback across projection versions needs an explicit cache-reset procedure
once the rollback is complete: old code deliberately cannot overwrite the newer
version during overlap. Raw events remain authoritative, and the old version can
still serve in-memory projections; durable restores stay unavailable until the
cache is reset or the new version is restored. Do not silently remove this guard.
The current patch does not change the projection version.

## Local delivery status — October 3

Final client source: `df5572d5c` (plus the primary implementation `1eb3302e0`).
The desktop release bundle and normal Android APK both built successfully.
The desktop executable contains the expected source stamp. After the last
refinements, all four PostgreSQL checks and 48 focused client checks passed,
and shared UI TypeScript passed again.

- Desktop bundle: `target/release/bundle/macos/Savi.app`.
- Android APK: `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`.
  SHA-256: `6dcc30721e7be2c0acf04335d3ccdb7bea994a18ce04c96f3158912dfa5dea48`.
- Neither client is installed yet. The desktop replacement guard detected Savi
  running before any backup/copy/removal. `/v2/info` still reports `0bbb36ae056b`;
  capture state lists two active captures. Do not replace or restart it until
  capture is safely finished. Viewing Settings in that old app does not verify
  the new client. The app was left on its library without preference changes.
- ADB lists no physical device. Resume physical-phone installation and testing
  after reconnection. No emulator result is being substituted.
- The isolated PostgreSQL cluster was stopped. No backend was deployed, no
  production records were mutated, and no PR was merged or created.

Before release, finish the installed-desktop and physical-phone checks, and
verify real-region database latency and current connection headroom. The
sequential consistent reads trade network round trips for correctness; switch to
one-statement grouped reads only if deployment-region measurements justify it.
