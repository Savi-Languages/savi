# `GET /v2/drive/status`

> New here? See the [concepts primer](../README.md).

> Whether the signed-in user has Google Drive connected (a stored refresh token). Cheap — no Google round-trip; the settings drawer polls this after launching the consent flow.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/drive.rs::get_status`

## Request

Path params: None. Query params: None.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "connected": true, "googleSub": null, "updatedAtMs": 1751800000000 }` or `{ "connected": false }`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | Broker not configured. |

`googleSub` is reserved (currently always `null` — the dance requests only `drive.file`, no `openid`).

## Related

- [`POST /v2/drive/oauth/start`](./post-drive-oauth-start.md), [`GET /v2/drive/token`](./get-drive-token.md), [`DELETE /v2/drive`](./delete-drive.md)
