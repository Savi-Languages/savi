# Request and database egress controls (SV-61)

## Scope

This change is stacked on the live-backend compatibility prerequisite, which preserves existing production APIs missing from main. It shares and bounds settings reads, makes vocabulary snapshot/event reads consistent, serializes snapshot publication, and adds transfer diagnostics. Adds gzip negotiation for existing responses. The new study coverage endpoint is extracted into a separate PR paired with #72. No schema migration or projection-version change.

The Firebase incident is separately established by Cloud Run response logs: on October 3, episode study responses accounted for 6,423,499,236 of 6,442,562,386 observed response bytes. These are HTTP response observations, not Supabase billing bytes. The companion client fix is in #72; local desktop/Pixel tests use the newer integration branch to preserve installed features. See [episode fix](firebase-egress.md), tracked separately in [SV-63](https://linear.app/tianxiao-cao/issue/SV-63).

## Settings

Concurrent settings reads share one request. Successful settings are cached for five seconds and cloned per consumer. Credential, backend, transport and settings-write changes invalidate cached results; stale in-flight responses cannot overwrite a newer scope. Reads wait for every in-flight same-account settings write to finish before rejoining a fresh read; JWT rotation within the same account does not fail a successful write. Same-account writes cause pending consumers to rejoin a fresh settings read instead of receiving an internal supersession failure; consent loads are generation-fenced so an older token or signed-out load cannot overwrite current consent. JSON values are copied without requiring structuredClone in older WebViews. Session-object replacement alone no longer repeats startup preference loads.

Failures share exponential 5–30 second cooldowns with up to 20% jitter; Retry-After may extend them. Unauthorized requests have a bounded 30-second cooldown and recover immediately when credentials change. Errors are never converted into default consent/settings. `getSettingsDiagnostics()` exposes counts and bounded static caller names, never settings values or credentials.

## PostgreSQL

Events and their count share one short read-only REPEATABLE READ transaction; BEGIN selects isolation/read-only mode in one command. The snapshot cursor and five component tables now share one SELECT, returning typed column arrays under one MVCC statement snapshot. Every array uses its table’s unique key ordering, including lemma_form’s position key from migration 0017. This removes serial snapshot round trips without adding JSON/JSONB fields, migrations, or projection-version changes. Unnamed statements preserve session-pooler collision safety. Both reads use one connection; transactions end before folding. See the regional measurements below.

Snapshot saves acquire an advisory transaction lock for each account and
language with a five-second timeout. Writers using this protocol reject
older projection versions. Within a version, the row count, sequence and
maximum event time must each stay level or advance. Older or incomparable
snapshots return `Superseded`.

During rollout, a pre-#85 writer can still overwrite a newer snapshot
because it ignores the lock and cursor checks. Drain old production
revisions and any tagged previews with write access before relying on
these guarantees. Check for repeated cursor warnings after the cutover.

A backend preview that increases the projection version must not read/write real learner projection caches in the shared production database: it could publish a version that current production cannot restore or replace, causing repeated full rebuilds. Use an isolated database for that preview or coordinate a production-compatible version strategy.

A rollback across projection versions needs a deliberate cache reset after the rollback, or restoring the newer version; never silently disable the publication guard. Raw events remain authoritative. This PR does not change the projection version.

`db_read` logs include query family, row count, elapsed milliseconds and `data_row_bytes_estimate` (DataRow framing plus raw field bytes). They exclude TLS, other protocol messages and pooler overhead, so they are NOT billed Supabase bytes. Full-fold logs distinguish no_valid_snapshot, restore_failed, event_count_mismatch and out_of_order_event. These read and full-fold diagnostics omit learner text and account IDs. The separate `cursor_regressed` warning below includes the account ID and language for repair.

## Connection and deployment limits

SAVI_DB_MAX_CONNECTIONS defaults to 3, accepts 1–5 and bounds acquisition at thirty seconds. SAVI_DB_APPLICATION_NAME labels connections using a restricted character set. The main-only deployment workflow sets three connections per instance and service/revision maxima of two; preview revisions get one connection and a maximum of one instance, with zero live traffic. Existing scale-to-zero behavior is preserved. Manual dispatch on a feature branch cannot deploy production.

Cloud Run maxima are soft bounds and old revisions may have larger pools. The October 9 live service had service/revision maxima of 20 and no explicit pool override (old default: five connections per instance). The new nominal production budget is six connections across two instances; account for old-revision overlap and tagged previews during rollout. These limits are not a distributed global semaphore. Backend previews share production data; all mutation and load tests for this PR use loopback PostgreSQL.

## Historical verification (October 9)

Commands:

```sh
NODE_OPTIONS=--no-experimental-webstorage pnpm --filter @savi/ui test --maxWorkers=1
pnpm --filter @savi/ui typecheck
SAVI_EGRESS_TEST_DATABASE_URL=postgres://savi_egress@127.0.0.1:55441/postgres cargo test -p savi-cloud --features postgres --test egress_consistency -- --ignored --test-threads=1
```

October 9 results:
- Six settings regression tests fail against main's old ApiClient and pass with this patch.
- Shared UI: 722 tests pass. One pre-existing WatchingReview timing failure occurred on the first run; the isolated test file (18 tests) and complete rerun pass without code changes to Review.
- Four isolated PostgreSQL tests pass: concurrent ingest/count consistency, concurrent snapshot publish/read consistency, stale-save protection/late commits, and a bounded eight-client workload.
- Existing backend checks: 82 API, 11 real-PostgreSQL, and 7 settings tests pass (100 total). Shared UI, web and desktop TypeScript checks pass; production web/service-worker build and version consistency pass.
- Installed desktop integration build: 0.79.0, source 0918e2ae09cd, preserving the newer existing app feature line. Its settings/cache implementation predates this transplant but contains the same behavior plus Review-dependent changes. It is not the standalone PR binary.
- Physical Pixel 8: normal integration APK updated successfully; Settings, library and Review navigation exercised without rating learner items. APK SHA256: 6dcc30721e7be2c0acf04335d3ccdb7bea994a18ce04c96f3158912dfa5dea48.
- The installed desktop rendered GATE24 episode 3 with Japanese text, readings and word-status colors. Subsequent same-episode analysis calls were approximately 60 seconds apart in Cloud Run logs; those are app response observations, not Supabase byte measurements.
- Seven observed production settings requests during the first 90 seconds of the desktop/phone smoke window returned 200. This is a smoke observation, not a controlled before/after billing benchmark.
- Reused-backend regression: seeded 4,096 existing SQLx statement names on the loopback connection. The unpatched cursor lookup fails with `prepared statement "sqlx_s_4" already exists`; unnamed transaction queries pass without clearing or adding named statements.
- Final combined source: 132 API/PostgreSQL/settings/study/Reading/Review integration tests, four egress consistency/workload cases, one PostgreSQL Reading race test, 34 study-library tests and PostgreSQL all-target compilation pass.
- Independent Claude CLI review was unavailable because its OAuth session expired; the desktop Opus 5.5 review is tracked in the PR handoff.

Local evidence is in ignored `.test-runtime/egress/`. Existing app data, recordings and credentials were preserved. Only local app bundles were replaced; the old desktop bundle is backed up. No production backend deployment or database migration has occurred.

## Current verification (October 10)

In the separately tracked client/coverage work, repeated full-study polling is replaced by small conditional coverage replies. Those coverage contract tests are extracted with the endpoint. Gzip/identity round-trip tests remain in this backend PR. Three additional regressions reproduced settings-read-during-save, false failure on same-account JWT renewal, and redundant analysis after minimizing during initial load; all now pass. Closing a definition without a learning action no longer forces a full legacy reanalysis.

The connection budget is six nominal production connections, with a thirty-second acquisition limit to allow sequential snapshot restores more headroom. This is not a measured production latency guarantee. The deployment workflow requires gcloud >=552.0.0; local help verified that version supports the service-level `--max` flag. Keep regional restore latency and overlapping revisions in the release checks.

Snapshot guards assume append-only events and atomic coordinated purges. An administrator deleting events or corrupting snapshot counts outside those paths requires deliberate cache repair; weakening monotonic publication would permit stale publishers to regress good state. Server Retry-After is honored rather than silently retried early.

## Release follow-up

After user merge and the repository deployment workflow: verify active revision, capture normal-use query-family row/byte estimates and rebuild reasons, compare with interval pooler metrics, and assess restore latency and pool waits. Exact historical per-query attribution remains a separate investigation. Passing tests does not prove a billing reduction or eliminate every legitimate full-history rebuild.

## October 11 review follow-up

The public coverage endpoint and its contract test/documentation are removed from this PR, preserving SV-61's no-public-endpoint-change scope. They remain separately tracked with the client release. The Reading unnamed-query fix from #86 is reconciled here.

Rejected same-version snapshots emit **WARNING** with `reason=cursor_regressed`, incoming/stored counts, sequence and event-time bounds, plus account ID/language for repair correlation. These are restricted server logs, permitted by docs/operations/observability.md; no vocabulary or credentials are logged, and this never reaches product analytics. One warning may mean a safely rejected late writer; repeated warnings together with `event_count_mismatch` full folds indicate repair is needed. Cloud Logging filter: `resource.type="cloud_run_revision" severity>=WARNING jsonPayload.message:"reason=cursor_regressed"`. Use repeated occurrences grouped by account/language, not a page on every safely rejected late writer. logging.rs emits structured severity/message JSON when K_SERVICE is set. This makes a log-based alert possible; no production alert policy is claimed installed.

Do not automatically accept a smaller snapshot: it can be a stale in-flight publisher. An operator should first verify an intentional event repair, stop concurrent publishers, and invalidate that account/language's derived snapshot cursor/components transactionally before rebuilding from the append-only log. Such live repair requires explicit scope approval; no event deletion or derived-state reset was run here.

Recheck snapshot latency with the [read benchmark](../../scripts/benchmarks/benchmark-snapshot-reads.py)
and its [baseline queries](../../scripts/benchmarks/snapshot-baseline-queries.json).
Compare cold and warm restores under the same conditions. Record the region,
dataset size and query timings. Measure production transfer and billing
separately.
