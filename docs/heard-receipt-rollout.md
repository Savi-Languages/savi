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

Validation and final review results are recorded below after execution.
