# Table: `drive_oauth_states`

> New here? See the [concepts primer](../README.md).

> Single-use state for an **in-flight** Google Drive OAuth dance: the CSRF `state` nonce that binds the (unauthenticated) browser callback to the signed-in user who started it, plus the PKCE verifier — which never leaves the cloud. Rows live minutes, not days.

- **Lives in:** cloud Postgres (savi-cloud) only
- **Defined in:** `crates/savi-cloud/migrations/0002_drive.sql`
- **Status:** active
- **Append-only / mutable:** ephemeral — consumed (deleted) on first callback, expired after 10 minutes, stale rows swept on each new dance.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `state` | TEXT | no | PRIMARY KEY. 128-bit random nonce (base64url), carried through Google's redirect. |
| `user_id` | TEXT | no | Who started the dance (`POST /v2/drive/oauth/start`'s authenticated user). |
| `pkce_verifier` | TEXT | no | RFC 7636 verifier; only its S256 challenge ever goes to Google, so an intercepted authorization code is useless without this row. |
| `created_at_ms` | BIGINT | no | TTL anchor — 10 minutes (`OAUTH_STATE_TTL_MS`, `crates/savi-cloud/src/store/rows.rs`). |

## Semantics

`oauth_state_take` is a DELETE…RETURNING — a state can be consumed exactly once, so a replayed callback URL fails closed. Expiry is checked by the callback handler after the take (the row is consumed either way).

## Related

- [`drive_tokens`](./drive_tokens.md) — where a successful dance lands
- Cloud API: [`post-drive-oauth-start`](../cloud-api/post-drive-oauth-start.md), [`get-drive-oauth-callback`](../cloud-api/get-drive-oauth-callback.md)
