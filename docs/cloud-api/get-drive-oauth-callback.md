# `GET /v2/drive/oauth/callback`

> New here? See the [concepts primer](../README.md).

> Google's OAuth redirect target — the user's **browser** lands here after the consent screen. Exchanges the authorization code for tokens, seals the refresh token at rest, and renders a plain "return to Savi" HTML page. Not called by API clients.

- **Surface:** cloud (savi-cloud)
- **Auth:** **None** (with `/v2/health`/`/v2/info`, an unauthenticated route) — the single-use `state` row IS the authentication, binding the callback to the signed-in user who called [`POST /v2/drive/oauth/start`](./post-drive-oauth-start.md).
- **Handler:** `crates/savi-cloud/src/drive.rs::get_oauth_callback`

## Request

Query params (set by Google, not by our clients):

| Param | Notes |
| --- | --- |
| `state` | The nonce from `oauth/start`. Consumed on first use (replay → `400`), expired after 10 minutes. |
| `code` | Authorization code; exchanged (with the server-held PKCE verifier + client secret) at `oauth2.googleapis.com/token`. |
| `error` | Set instead of `code` when the user backs out (e.g. `access_denied`). |

## Response

Always `text/html` — a human is looking at this. Static, script-free, secret-free pages:

| Status | Page |
| --- | --- |
| `200 OK` | "Almost connected — return to Savi and confirm the Google account to finish connecting." |
| `400 Bad Request` | Invalid/replayed/expired state, user denial, or missing code. |
| `502 Bad Gateway` | The exchange with Google failed, or Google issued no refresh token. |
| `501 Not Implemented` | Broker not configured. |

## Behaviour

On success: the refresh token is AES-256-GCM sealed (`crates/savi-cloud/src/crypto.rs`) and upserted into [`drive_tokens`](../database/drive_tokens.md) as **unconfirmed**, together with the linked Google account's email (Drive `about` lookup, best-effort). An unconfirmed link mints nothing — the signed-in app must finish with [`POST /v2/drive/confirm`](./post-drive-confirm.md) after showing the user which Google account was linked. This split is the defense against OAuth account-linking CSRF: the browser callback alone cannot prove it belongs to the user who started the dance.

**Security notes** (see the invariants comment atop `drive.rs`):

- The handler never logs or echoes query parameters — `code` is a live (single-use, short-lived, PKCE-bound) credential. Known accepted residual: Cloud Run's request log records the callback URL; the code there is useless without both the client secret and the PKCE verifier, neither of which is logged anywhere.
- If a `TraceLayer` is ever added to the router, it must exclude this route's query strings.
- No response ever contains the refresh token; there is no read-back route for it anywhere.

## Related

- [`POST /v2/drive/oauth/start`](./post-drive-oauth-start.md) — mints the `state` this consumes
- [`../database/drive_oauth_states.md`](../database/drive_oauth_states.md), [`../database/drive_tokens.md`](../database/drive_tokens.md)
