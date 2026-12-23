# PR #87 review record

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

Review date: 2026-10-10 UTC. This records review preparation, not approval to
merge or deploy. The user controls merging; the dependency order is #86 → #85
→ #87, followed by reconciliation of the client work in #72.

## Independent review

- Route: authenticated Claude Code CLI, read-only, no tools or slash commands.
- Requested and confirmed actual model: `claude-opus-5-5` (Opus 5.5).
- Base: `9d76f24c33fc1a9ca4b283f55ed021ce222d3d61`.
- Final reviewed implementation/tests: `7e8a9a09133bee82ecac2bb7ba43e3e239927cc5`.
- Input: complete base-to-head diff plus relevant ingestion, migration/runtime
  role, dependency and snapshot context. No credentials or production data.
- Verdict: ready for human review; no confirmed blockers, high or critical
  findings. This is not Leon's approval or proof of correctness.
- Later changes only record results and clarify the JSON extractor's 400/422
  documentation; they do not alter the reviewed implementation or tests.

## Findings and verification

The first review of `994e7e48` raised four medium **verification questions**,
not four confirmed defects. Codex checked the source and tests:

1. **Ingestion side effects:** `routes::ingest` performs the store write and
   deck invalidation. The receipt path preserves both. The entire tail of
   `PgStore::ingest` only inserts other event kinds, reads `events_seq` for its
   response and commits; it has no skipped notification or projection-dirtying
   write. The added regression proves report/distribution refresh after a new
   receipt and no rebuild/count increase on replay.
2. **Database role:** `main.rs::build_store` migrates and serves through the
   same `PgStore` and URL. Owner access and ordinary-role RLS denial passed on
   disposable PostgreSQL. Documentation now explains the separate-migrator
   caveat. Production credentials or grants were not inspected or changed.
3. **Event-ID uniqueness:** the API contract now requires IDs unique across
   all devices/installations on an account and recommends UUIDs. A resettable
   per-device counter is not a valid producer design. Client code stays in #72.
4. **Compilation:** default all-target compilation and PostgreSQL-feature CI
   passed. The necessary dependencies were already declared; no lockfile or
   dependency expansion was needed.

The final review raised two further conditional medium questions:

- **Migration numbering:** `PgStore::migrate` loads applied filenames into a
  set and checks each embedded filename. It does not track a maximum number,
  reject unknown ledger names or skip unrecorded lower numbers. The live
  `codex/review-knowledge` migration listing was checked: it ends at 0031 and
  does not claim a different 0032. The original #72 receipt file is the source
  of this 0032. Repeat migration execution passed locally and in CI.
- **Account erasure:** searches of tracked source/scripts and deletion paths
  found no implemented whole-account-erasure workflow to update. Existing
  `purge_user_events_and_projection` is explicitly a test cleanup, now includes
  receipts, and is tested for account isolation. Settings-leaf, Drive-token,
  API-key and simulation deletion are not account erasure. Any future erasure
  workflow must include receipts; this PR does not claim to implement one.

Low-priority follow-ups addressed: added a golden request-hash assertion,
indexed the new documentation, corrected the 400/422 descriptions, and
replaced the rollout placeholder with actual verification evidence.

## Accepted limitations and release gates

- The shared encounter helper now uses unnamed statements for **legacy ingest
  as well as receipt ingest**. This preserves payload/transaction semantics
  while removing a named-statement collision surface. Existing PostgreSQL
  ingestion and the inherited pooler-statement regression passed locally.
- Receipt preflight adds a database round trip. Concurrent duplicates can
  briefly occupy the bounded pool; the transaction does not acquire another
  connection while holding its unique-row claim. No production latency claim.
- RLS protects ordinary row access, not owners/BYPASSRLS or separately granted
  `TRUNCATE` privileges. `REVOKE ... FROM PUBLIC` is not a revocation of every
  possible explicit hosted-role grant. Direct SQL/privileged RPC access and
  hosted grants remain an operator security boundary; production ACLs were
  not audited. Additional hosted-role privilege hardening is not included.
- A failed acceptance test can leave its synthetic probe role behind. The
  fixture is disposable and loopback-only; no shared database is used.
- Report-cache behavior is directly asserted on the in-memory HTTP fixture;
  real PostgreSQL tests assert persisted encounters, atomicity, isolation,
  reconnect replay and existing storage behavior. A combined PG report-cache
  assertion remains optional additional coverage.
- Before release, coordinate the version/capability signal and reconcile the
  stack onto main. Do not enable #72's durable producer merely because an old
  server accepts the optional field; old servers can ignore it. Keep receipts
  on rollback and disable receipt-dependent producers before rolling back.
- No merge, preview, production migration, deployment, or device installation
  was performed. Cloud deployment jobs reporting success were checked at the
  step level: authentication and actual deployment steps were skipped.

See [test commands and results](heard-receipt-rollout.md).

## 2026-10-11 retention and latency follow-up

Runtime head `837a110d519bee3ac0e1cbfc48245838dc7f175a` incorporates base
`f284bd5e` without reverting its single-statement snapshot restore or combined
transaction BEGIN. Both original reviewer requests are resolved: no normal-path
preflight SELECT, and receipts are bounded by a 30-day immutable producer window
with 90-day server retention. Expired requests return terminal success without
new exposure, including for already-installed clients. Missing/future timestamps
are rejected; malformed client rows remain available for repair.

New retention tests were red before the implementation. Latest real loopback
PostgreSQL run passed all five inherited consistency/workload tests and receipt
acceptance, including 1,001-row bounded cleanup and replay after collection.
Ten heard API tests, the canonical-hash golden, and exact retry-window boundary
tests cover the HTTP/hash contract. Shared client queue tests pass separately.

Claude Code CLI actually used `claude-opus-5-5` for independent read-only reviews.
The review found and prompted fixes for an edited historical migration (reverted),
old-client expiry blocking (terminal 200), preview cleanup (default-off gate),
rollback safety documentation, and the removed golden hash (restored as a pure
test). Its final base comparison raised a stale-base concern; merging f284bd5e
and rerunning inherited real-PG tests resolved it. Final verdict: no remaining
blocker. The reviewer had tools disabled; Codex separately verified ancestry,
scoped diff and tests rather than treating its claimed repository inspection as
a tool observation.

GC is disabled for previews. No production migration or cleanup ran. A read-only
2026-10-11 production existence check showed the receipt table is not deployed.
Version/capability coordination for normal native producer enablement remains in
#72. This backend preserves legacy no-ID requests and does not enable that client.

## Receipt-required native rollout follow-up

Implementation `e571db46`, expanded contract tests `4bc9ea16`. Adds the dedicated
`/v2/events/heard-once` route and `heardOnceV1` capability. Native queue entries
persist strict routing and require matching receipt echoes; older server revisions
return 404, retaining the original item with bounded retry backoff. Optional IDs
on the legacy route cannot provide that rollback guarantee.

Opus 5.5 read-only CLI review found no server correctness blocker. Codex verified
the label-gated preview workflow (the label remains absent), the existing table
doc and the global version bump to 0.76.4. Removed obsolete capability-only docs,
added strict route null/empty-ID, missing-time, changed-content and expiry cases,
and ran real PostgreSQL acceptance through the strict route. All passed. ASB #55
is the version-only companion. No production migration or deployment occurred.
