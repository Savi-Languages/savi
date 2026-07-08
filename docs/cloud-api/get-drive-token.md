# `GET /v2/drive/token`

> New here? See the [concepts primer](../README.md).

> Mint a short-lived Google Drive **access token** for the signed-in user, so any device can talk to `googleapis.com` directly (upload, list, stream). The refresh token never leaves the cloud — this route is the only credential clients ever see.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/drive.rs::get_token`

## Request

Path params: None. Query params: None.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body: `{ "accessToken": "ya29…", "expiresAtMs": 1751803600000 }`. Served with `Cache-Control: no-store`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Google Drive is not connected for this user. |
| `409 Conflict` | The link is **pending confirmation** ([`POST /v2/drive/confirm`](./post-drive-confirm.md)) — unconfirmed links mint nothing. |
| `410 Gone` | The refresh token is dead — the user revoked access at Google. The stored row is **deleted**; the client should surface "Reconnect Google Drive". |
| `502 Bad Gateway` | Google's token endpoint failed (transient; retry later). |
| `501 Not Implemented` | Broker not configured. |

## Behaviour

- Tokens are minted with the refresh grant and cached **in process memory** per user until ~5 minutes before expiry — repeated calls are cheap and hit Google at most ~hourly per user.
- Client handling contract: keep the token in **JS memory only** (never localStorage/IndexedDB/URLs); refetch on expiry or on a Drive `401`.
- Blast radius by construction: `drive.file` scope (savi-created files only), ≤ 1 h lifetime, revocable at Google or via [`DELETE /v2/drive`](./delete-drive.md).

## Related

- [`GET /v2/drive/status`](./get-drive-status.md) — connection state without minting
- [`DELETE /v2/drive`](./delete-drive.md) — disconnect + revoke
