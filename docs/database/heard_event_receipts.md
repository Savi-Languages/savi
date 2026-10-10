# `heard_event_receipts` (cloud only)

Request-level deduplication for `POST /v2/events/heard`, introduced by
`0032_heard_event_receipts.sql`. Numbers 0027–0031 are already used by the newer
review integration branch; this migration does not depend on them.

| Column | Type | Meaning |
| --- | --- | --- |
| `user_id` | TEXT | Authenticated account, never supplied by the request body. |
| `event_id` | TEXT | Client's immutable listen ID, 1–128 characters. |
| `request_hash` | TEXT | 64-character SHA-256 fingerprint of the versioned canonical request. |
| `lemmas` | BIGINT | Nonnegative original reportable-token count, including zero. |
| `created_at_ms` | BIGINT | Server receipt creation time. |

The primary key is `(user_id, event_id)`; its index serves the lookup and
concurrent insert arbitration. The receipt is an immutable record of a request,
not word-knowledge state or a recomputable projection.

## Atomicity

The store starts a READ COMMITTED transaction, inserts the receipt with
`ON CONFLICT DO NOTHING`, and checks whether it won. A winner inserts the entire
encounter batch and commits. A loser reads the committed winner in a new
statement, rejects a mismatched fingerprint, and returns the original count
without writing tokens. The optional pre-analysis lookup is only a fast path.
Do not split the receipt and token writes across transactions/connections.

## Privacy, access and retention

- No raw audio or sentence text is stored here, but the fingerprint is **not
  anonymized**: known text can be guessed and hashed. Treat the table as private
  account metadata; do not log IDs or hashes to product analytics.
- Row-level security is enabled with no direct-client policies. PUBLIC table
  privileges are revoked. Only the server's migration/table-owner or authorized
  bypass-RLS database role should access it; ordinary client roles cannot read
  or insert receipts even if hosted defaults grant table privileges.
  `main.rs::build_store` runs migrations and serves requests through the same
  `PgStore`/`DATABASE_URL`, so newly created tables have the runtime role as
  owner. A future separate migrator must deliberately provision the server's
  access; do not grant receipts to ordinary client roles to resolve a 500.
- No automatic TTL: a long-offline client can retry after an arbitrary delay.
  Expiring a receipt would allow that old listen to count again. Storage grows
  by one compact row per ID-bearing listen; define an enforceable replay window
  before adding retention cleanup.
- Existing isolated event-test cleanup removes receipts together with the
  account's events; tests assert other accounts are unaffected. Any future
  account-erasure workflow must likewise remove this account's receipts along
  with its learning events. This migration performs no historical backfill or
  data deletion and cannot repair previously duplicated counts.

## Verification / rollback

`heard_receipts_postgres.rs` is explicitly ignored unless selected with
`--ignored`, and fails if its dedicated connection variable is absent. It
refuses non-loopback or non-`savi_heard_qa` databases.
It covers eight simultaneous HTTP retries, new-connection recovery, separate
accounts/listens, conflicting payloads, changed/empty analysis, transaction
failure, and direct-client RLS restrictions. Use `SAVI_HEARD_TEST_DATABASE_URL`,
never the normal `DATABASE_URL`.

Rollback application code without dropping this additive table. Retain receipts
and disable receipt-dependent clients first; an old handler ignores event IDs.
Production and shared-database preview migrations are live writes, not local QA.
