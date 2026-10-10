# Heard-event receipt backend (SV-55)

## Scope and source

Backend-only extraction of `8c7d180ee1789952b907aa22655d153a0f988de9`
from PR #72. The release base is PR #85 (`9d76f24c33fc1a9ca4b283f55ed021ce222d3d61`),
which depends on PR #86 preserving the APIs already used by installed clients.
Merge order is **#86, #85, this backend PR**, controlled by the user.
No mobile/UI code, queue implementation, native feature enablement, or release
version bump is extracted. The global version and ASB coordination belong to
the later release preparation; this is review preparation, not a release.

The endpoint and schema were explicitly approved in the original task; this
extraction preserves that contract. PR #72 owns the client follow-up and must
reconcile these backend files when the focused change lands, not reintroduce
the older store over #85's pool/snapshot changes.

## Design and risk checks

1. Existing behavior: a lost response followed by a retry inserts another batch
   because the legacy handler generates fresh token IDs. The original receipt
   implementation and tests already exist on #72; they were not invented anew
   for this extraction.
2. Target: identical account/event requests return the original result, distinct
   listens count separately, and changed content conflicts without mutation.
3. Minimal path: optional `eventId`, an immutable per-account receipt, and a
   shared encounter insertion helper. No client change is necessary for legacy
   compatibility, but legacy callers remain non-idempotent until they send IDs.
4. Risks: concurrent claims, lost replies, empty/changing analyzer output,
   account isolation, pooler statement collisions, and partial transaction
   failure. A check-then-write implementation is insufficient; receipt and
   encounters must commit together. New receipt queries use unnamed statements
   while preserving #85's existing connection and snapshot controls.
5. Verification/release: real loopback PostgreSQL, HTTP-router tests, existing
   store/Reading/study regressions, and an independent adversarial review.
   No production credentials, writes, migration, preview label, merge, or
   deployment are part of this task. The additive table remains on rollback;
   disable receipt-dependent clients before reverting the handler. Never drop
   receipts while an offline client may retry.

PostgreSQL's [Read Committed semantics](https://www.postgresql.org/docs/current/transaction-iso.html)
allow the statement after a losing `ON CONFLICT DO NOTHING` to see the winner's
commit. [Row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
defaults to denying ordinary roles when enabled without policies; table owners
and privileged server roles are a separate trust boundary, tested explicitly.

## Validation commands

```sh
cargo check -p savi-cloud --all-targets --locked
cargo test -p savi-cloud --features postgres --locked --lib --test api --test live_route_compat --test mobile_study --test reading --test watch_review --test settings
SAVI_HEARD_TEST_DATABASE_URL=postgres://savi_receipts@127.0.0.1:55483/savi_heard_qa cargo test -p savi-cloud --features postgres --locked --test heard_receipts_postgres -- --ignored --test-threads=1
DATABASE_URL=postgres://savi_receipts@127.0.0.1:55483/savi_heard_qa cargo test -p savi-cloud --features postgres --locked --test postgres -- --test-threads=1
```

The receipt acceptance test refuses shared hosts and database names, is
explicitly ignored by ordinary runs, and fails without the dedicated variable
when explicitly requested. `.github/workflows/heard-receipts.yml` provides a
PostgreSQL 17 service and runs on draft PRs too. It has read-only repository
permissions and no deployment, cloud-auth, or production-secret steps.

## Verified results (2026-10-10 UTC)

Implementation/test head: `7e8a9a09133bee82ecac2bb7ba43e3e239927cc5`.
Later review-record/API-doc edits do not change this tested code.

- [Full focused CI](https://github.com/Savi-Languages/savi/actions/runs/38034338031)
  passed: default-feature all-target compilation and **317 tests**, zero
  failures. Breakdown: library 179, API 87, live-route compatibility 1, mobile
  study 5, Reading 4, settings 7, watch review 22, real PostgreSQL receipt
  acceptance 1, existing PostgreSQL storage 11. CI used PostgreSQL 17.
- Two pre-existing isolated-database tests remain ignored in the normal CI
  command. Both were explicitly run and **passed locally on PostgreSQL 16**:
  `snapshot_transactions_tolerate_existing_pooler_statement_names` and
  `postgres_reading_preserves_ownership_and_single_winner_progress`.
- Local default-feature API suite: **87 passed**. The focused `heard_` filter
  also passed all 9 selected tests, including the new report-cache regression
  and golden request hash.
- Local PostgreSQL 16: receipt acceptance **1 passed**, existing store tests
  **11 passed**. Receipt acceptance exercises eight concurrent retries,
  conflicting requests, fresh-connection replay, account isolation, new
  listens, changed/empty analysis, failed-write rollback, RLS and fixture purge.
- The local server was stopped after verification. Test roles/data were only
  in the explicitly named disposable local databases; no production URL was
  used. No regular apps were replaced.
- Independent read-only **Claude Code Opus 5.5** review of the full final code
  diff found no confirmed blockers, high or critical findings. Codex checked
  its conditional migration/erasure questions against source. See the
  [review record](heard-receipt-review.md) for resolutions and accepted limits.

Additional explicit inherited-check command (separate disposable database and
role because the inherited tests enforce this URL prefix):

```sh
SAVI_EGRESS_TEST_DATABASE_URL=postgres://savi_egress@127.0.0.1:55441/savi_egress_qa cargo test -p savi-cloud --features postgres --locked --lib --test reading -- --ignored --test-threads=1
```

The extraction reused the original implementation/regressions; this task does
not claim a fresh red-before-fix reproduction. Review-ready does not mean
released: dependency reconciliation, release-version/capability coordination,
human approval, and the user-controlled merge/deployment workflow remain.
