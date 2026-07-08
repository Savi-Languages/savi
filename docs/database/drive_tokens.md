# Table: `drive_tokens`

> New here? See the [concepts primer](../README.md).

> One Google Drive refresh token per user, **sealed at rest** — the cloud brokers OAuth for the user's own Drive (audio sync) but never proxies audio bytes. There is deliberately **no route that reads this row back out**; the only thing clients ever receive is a short-lived access token from [`GET /v2/drive/token`](../cloud-api/get-drive-token.md).

- **Lives in:** cloud Postgres (savi-cloud) only
- **Defined in:** `crates/savi-cloud/migrations/0002_drive.sql`
- **Status:** active
- **Append-only / mutable:** mutable (upsert on reconnect, deleted on disconnect/revocation) — credential storage, not event data.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `user_id` | TEXT | no | PRIMARY KEY. Supabase JWT `sub`. |
| `refresh_token_enc` | BYTEA | no | AES-256-GCM sealed refresh token: `nonce(12) ‖ ciphertext ‖ tag(16)` (`crates/savi-cloud/src/crypto.rs`). |
| `google_email` | TEXT | yes | The linked Google account (Drive `about` lookup at link time; NULL if it failed). Shown to the user at confirm time so a foreign account is visible. |
| `confirmed` | BOOLEAN | no | FALSE until the signed-in app calls [`POST /v2/drive/confirm`](../cloud-api/post-drive-confirm.md). Unconfirmed rows mint nothing — the OAuth account-linking-CSRF defense (the browser callback can't prove it's the initiating user). Reset to FALSE on every reconnect. |
| `scope` | TEXT | no | Granted scope, normally `https://www.googleapis.com/auth/drive.file`. |
| `created_at_ms` | BIGINT | no | First connect; preserved across reconnects. |
| `updated_at_ms` | BIGINT | no | Last (re)connect. |

## Key management

The sealing key is the `DRIVE_TOKEN_KEY` env var (base64, 32 bytes; Secret Manager-backed on Cloud Run) and **never touches the database** — a DB dump alone yields nothing. Losing the key is recoverable: users reconnect (a new refresh token replaces the old; the orphaned grant can be revoked from Google's account page). Rotating the key = decrypt-with-old/re-seal-with-new, or simply forcing reconnects the same way.

## Related

- [`drive_oauth_states`](./drive_oauth_states.md) — the in-flight dance state
- Cloud API: [`post-drive-oauth-start`](../cloud-api/post-drive-oauth-start.md), [`get-drive-oauth-callback`](../cloud-api/get-drive-oauth-callback.md), [`get-drive-token`](../cloud-api/get-drive-token.md), [`get-drive-status`](../cloud-api/get-drive-status.md), [`delete-drive`](../cloud-api/delete-drive.md)
