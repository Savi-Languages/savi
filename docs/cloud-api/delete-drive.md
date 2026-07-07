# `DELETE /v2/drive`

> New here? See the [concepts primer](../README.md).

> Disconnect Google Drive: **forget** the refresh token on our side (delete the stored row + drop the mint cache) **without revoking** the Google grant. Files already in the user's Drive are untouched — they belong to the user.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/drive.rs::delete_drive`

## Request

Path params: None. Query params: None. No body.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true }` — idempotent; disconnecting when not connected is still `200`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | Broker not configured. |

## Behaviour

**Why we don't revoke:** under the `drive.file` scope the app's access is per-file and bound to the OAuth *grant*. Revoking destroys the grant, so a later reconnect gets a fresh grant that can't see any files/folders the app created before — the user loses their whole synced library + vault and ends up making a duplicate vault. We alone held the refresh token and now delete it, so we can mint no further access tokens; leaving the grant intact is exactly what lets a reconnect resume the same vault and episodes. A user who wants a hard revoke removes the app at myaccount.google.com.

Clients additionally zero their in-memory access token and flip `audioSync.enabled` to `false` (keeping `vaultFolderId` so a reconnect reuses the same folder; see [`PUT /v2/settings/{key}`](./put-settings-key.md)). This is also how a user **rejects a pending link** whose `googleEmail` they don't recognize (see [`POST /v2/drive/confirm`](./post-drive-confirm.md)).

## Related

- [`GET /v2/drive/status`](./get-drive-status.md) — shows `connected: false` afterwards
- [`../database/drive_tokens.md`](../database/drive_tokens.md)
