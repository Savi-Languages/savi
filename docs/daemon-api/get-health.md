# `GET /v2/health`

> Liveness probe: confirms the daemon is up and the caller's credential is accepted.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** LAN token (`Authorization: Bearer <token>` or `?token=`) or the pinned owner's Supabase JWT (header only) — see [`POST /v2/auth/trust`](post-auth-trust.md)
- **Handler:** `crates/savi-daemon/src/lib.rs` (inline closure in `build_router`)

## Request

None. No path params, query params, or body. (The `?token=` query param is consumed by the auth middleware, not the handler.)

## Response

| Status | When |
| --- | --- |
| `200 OK` | Always, when the credential is valid. |
| `401 Unauthorized` | Missing or wrong credential (auth middleware). |

```json
{ "ok": true }
```

## Behaviour

Pure liveness check — the route is a `get(|| async { Json(...) })` closure with no state access, no store lock, and no side effects. Because every route (this one included) sits behind the auth middleware, a `200` also proves the caller's credential is accepted. Useful as the player's "is the daemon reachable and am I authed?" handshake — and it's what the extension's port discovery probes (with the account JWT) when the daemon's configured port stops answering.

## Related

- [`README.md`](README.md) — daemon endpoint index and auth/posture notes.
