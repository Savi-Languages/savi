# `POST /v2/drive/confirm`

> New here? See the [concepts primer](../README.md).

> Finalize a **pending** Google Drive link. The [callback](./get-drive-oauth-callback.md) stores a completed dance *unconfirmed* — usable for nothing — because a browser redirect can't prove it's the user who started the dance (desktop consent runs in the system browser, outside any savi session). The client shows the pending link's `googleEmail` from [`GET /v2/drive/status`](./get-drive-status.md) and calls this on the user's explicit approval — the authenticated half of the handshake, and the defense against OAuth account-linking CSRF.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/drive.rs::post_confirm`

## Request

Path params: None. Query params: None. Empty body.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true, "googleEmail": "leon@gmail.com" }` (email may be `null` if Google's about-lookup failed at link time). Idempotent — confirming a confirmed link is still `200`. |
| `404 Not Found` | No link (pending or otherwise) to confirm. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | Broker not configured. |

## Behaviour

Why this exists: an attacker who lures the victim's single-use `state` into a consent completed with the **attacker's** Google account would otherwise silently point the victim's uploads at attacker-controlled Drive. With the confirm step, that attack only ever produces a pending row whose foreign email the victim sees in the settings drawer and rejects (via [`DELETE /v2/drive`](./delete-drive.md)). Until confirmed, [`GET /v2/drive/token`](./get-drive-token.md) answers `409`.

## Related

- [`GET /v2/drive/status`](./get-drive-status.md) — where the client reads `pendingConfirmation` + `googleEmail`
- [`GET /v2/drive/oauth/callback`](./get-drive-oauth-callback.md) — why the callback alone can't finalize
