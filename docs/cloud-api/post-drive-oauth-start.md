# `POST /v2/drive/oauth/start`

> New here? See the [concepts primer](../README.md).

> Begin connecting the user's own Google Drive (audio sync). Mints a single-use `state` nonce bound to the caller plus a PKCE challenge, and returns the Google consent URL the client must open **in the system browser** (Google blocks OAuth inside embedded webviews).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/drive.rs::post_oauth_start`

## Request

Path params: None. Query params: None. Empty body.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body: `{ "authUrl": "https://accounts.google.com/o/oauth2/v2/auth?..." }`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | Drive broker not configured on this deployment (`GOOGLE_OAUTH_*` env unset). |

## Behaviour

The consent URL requests scope `https://www.googleapis.com/auth/drive.file` (non-sensitive: the app sees only files it creates) with `access_type=offline&prompt=consent` so Google issues a refresh token on every completed dance. The URL carries:

- `state` — 128-bit single-use nonce, stored in [`drive_oauth_states`](../database/drive_oauth_states.md) bound to the authenticated user, 10-minute TTL. This is what authenticates the (unauthenticated) [callback](./get-drive-oauth-callback.md).
- `code_challenge` (+ `method=S256`) — the PKCE challenge. The verifier is stored server-side and **never leaves the cloud**, so an intercepted authorization code is useless.

The flow: client opens `authUrl` in the system browser → user approves → Google redirects to the [callback](./get-drive-oauth-callback.md) → client polls [`GET /v2/drive/status`](./get-drive-status.md) until `connected`.

## Related

- [`GET /v2/drive/oauth/callback`](./get-drive-oauth-callback.md) — where the browser lands
- [`GET /v2/drive/token`](./get-drive-token.md) / [`GET /v2/drive/status`](./get-drive-status.md) / [`DELETE /v2/drive`](./delete-drive.md)
