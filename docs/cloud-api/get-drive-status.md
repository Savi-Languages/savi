# `GET /v2/drive/status`

> New here? See the [concepts primer](../README.md).

> The signed-in user's Google Drive link state: not connected, **pending confirmation** (the OAuth dance completed but the user hasn't approved the linked account), or connected. Cheap — no Google round-trip; the settings drawer polls this after launching the consent flow, then shows the pending `googleEmail` for the [confirm](./post-drive-confirm.md) step.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/drive.rs::get_status`

## Request

Path params: None. Query params: None.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | One of the three shapes below. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | Broker not configured. |

```json
{ "connected": false }
{ "connected": false, "pendingConfirmation": true, "googleEmail": "leon@gmail.com", "updatedAtMs": 1751800000000 }
{ "connected": true, "googleEmail": "leon@gmail.com", "updatedAtMs": 1751800000000 }
```

`googleEmail` comes from the Drive `about` lookup at link time (works under bare `drive.file`); `null` if that lookup failed — the UI should then show "unknown Google account" and let the user decide.

## Related

- [`POST /v2/drive/confirm`](./post-drive-confirm.md) — what a `pendingConfirmation` state is waiting for
- [`POST /v2/drive/oauth/start`](./post-drive-oauth-start.md), [`GET /v2/drive/token`](./get-drive-token.md), [`DELETE /v2/drive`](./delete-drive.md)
