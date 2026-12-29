# `POST /v2/auth/trust`

> Provision account-JWT trust: hand the daemon the Supabase JWKS public keys plus the signed-in user's `sub` to pin as the machine's owner. After this call, every route also accepts that owner's Supabase JWT as the bearer.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon LAN token (`Authorization: Bearer <token>` or `?token=`) — this is the call that *bootstraps* JWT auth, so it can't require a JWT itself. (Once provisioned, the pinned owner's JWT also authenticates it, like any route.)
- **Handler:** `crates/savi-daemon/src/http/account_auth.rs::post_auth_trust` (verification logic in `crates/savi-daemon/src/auth_jwt.rs`)

## Request

JSON body (camelCase):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `jwks` | object | yes | The project JWKS document, exactly as served at `<supabase>/auth/v1/.well-known/jwks.json`. Keys without a `kid` are skipped; EC P-256/P-384 and RSA keys are supported (Supabase signs ES256). |
| `ownerSub` | string | yes | The signed-in user's Supabase user id (`session.user.id` / the JWT `sub`) to pin as the owner. Non-empty after trimming. |

```json
{
  "jwks": { "keys": [{ "kty": "EC", "crv": "P-256", "kid": "…", "x": "…", "y": "…", "alg": "ES256" }] },
  "ownerSub": "5f4c…-…"
}
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Trust installed (replaces any previous keys + owner). |
| `400 Bad Request` | Malformed JWKS, no usable keys, or empty `ownerSub`. The **previous** trust, if any, is kept. |
| `401 Unauthorized` | Missing/wrong credential (auth middleware). |

```json
{ "ok": true, "keys": 1 }
```

`keys` is the number of usable verification keys installed.

## Behaviour

The daemon performs **no outbound I/O** — it never fetches the JWKS itself. The desktop webview (which has network access and the Supabase URL) fetches the JWKS and posts it here on **every app boot and auth-state change** (login, session restore, the ~hourly token refresh). That re-provisioning cadence is also how rotated signing keys reach the daemon: there is no daemon-side refresh or rotation logic.

Trust **persists across restarts** at `<library>/.trust.json` (savi#30). A successful call is written there (atomically — temp file + rename, `0600`), and a starting daemon restores the last provisioning before it serves its first request, so a restarted daemon resumes verifying the same owner. This matters for any daemon the app *doesn't* re-provision — a `savi-dev` under launchd whose port the app's embedded daemon couldn't take. Until the first call ever (or with an absent/unreadable file, which is ignored and logged, never fatal), JWT auth fails closed and the LAN token is the only accepted credential. A rejected call (bad JWKS, empty owner) changes nothing, in memory or on disk.

Once provisioned, the auth middleware accepts — on every route, `GET /v2/health` included (the extension's port discovery probes it with the JWT) — a bearer that is either:

1. the **LAN token** (transition path, and the shell↔daemon provisioning secret this endpoint is called with), or
2. a **Supabase JWT** that verifies against the provisioned JWKS (signature under the key's own pinned algorithm — never the token header's, `aud=authenticated`, unexpired) **and** whose `sub` equals the pinned `ownerSub`. A different account's valid JWT is rejected — the daemon serves exactly one owner.

The `?token=` query fallback (for `<audio>` elements) accepts **only the LAN token** — a JWT in a URL would leak into logs and history.

Honest framing: this is an identity + UX upgrade over the copy-pasted LAN token, not a fundamentally stronger trust mechanism — a JWT is still a bearer secret over loopback. What it adds: nothing to paste, automatic expiry/rotation, and requests that name an account (which is what makes owner pinning possible).

## Related

- [`GET /v2/health`](get-health.md) — the probe clients use to check "reachable + authed" with either credential.
- [`README.md`](README.md) — daemon endpoint index and the full auth/posture notes.
- Cloud counterpart: the cloud verifies the same JWTs itself ([`crates/savi-cloud/src/auth.rs`](../../crates/savi-cloud/src/auth.rs)) — it has network access, so it fetches and refreshes the JWKS directly.
