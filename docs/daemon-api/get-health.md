# `GET /v2/health`

> Liveness probe: confirms the daemon is up and the bearer token is accepted.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/lib.rs` (inline closure in `build_router`)

## Request

None. No path params, query params, or body. (The `?token=` query param is consumed by the auth middleware, not the handler.)

## Response

| Status | When |
| --- | --- |
| `200 OK` | Always, when the token is valid. |
| `401 Unauthorized` | Missing or wrong token (auth middleware). |

```json
{ "ok": true }
```

## Behaviour

Pure liveness check — the route is a `get(|| async { Json(...) })` closure with no state access, no store lock, and no side effects. Because every route (this one included) sits behind the auth middleware, a `200` also proves the caller's token matches the daemon's configured token. Useful as the player's "is the daemon reachable and am I authed?" handshake.

## Related

- [`README.md`](README.md) — daemon endpoint index and auth/posture notes.
