# `DELETE /v2/drive`

> New here? See the [concepts primer](../README.md).

> Disconnect Google Drive: revoke the refresh token at Google (best-effort — revocation kills every derived access token server-side too), delete the stored row, and drop the mint cache. Files already in the user's Drive are untouched — they belong to the user.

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

Revocation at Google is best-effort: the local row is deleted regardless, so a Google outage cannot leave the account "stuck connected". Clients additionally zero their in-memory access token and flip `audioSync.enabled` to `false` (see [`PUT /v2/settings/{key}`](./put-settings-key.md)). This is also how a user **rejects a pending link** whose `googleEmail` they don't recognize (see [`POST /v2/drive/confirm`](./post-drive-confirm.md)).

## Related

- [`GET /v2/drive/status`](./get-drive-status.md) — shows `connected: false` afterwards
- [`../database/drive_tokens.md`](../database/drive_tokens.md)
