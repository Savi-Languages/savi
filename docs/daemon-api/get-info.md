# `GET /v2/info`

> Build identification: the global semver, git SHA, and build timestamp of the running daemon.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** LAN token or owner JWT, like every daemon route (loopback is not a trust boundary)
- **Handler:** inline in `crates/savi-daemon/src/lib.rs::build_router`

## Request

No parameters.

## Response

| Status | Body |
| --- | --- |
| `200 OK` | build info JSON |
| `401 Unauthorized` | Missing/wrong credential. |

```json
{ "service": "savi-daemon", "version": "0.1.0", "gitSha": "a1b2c3d4e5f6", "builtAt": "2026-07-05T12:00:00Z" }
```

## Behaviour

`version` is the **global semver** (Cargo workspace version, synced from the root `package.json` via `pnpm version:set`); `gitSha`/`builtAt` are baked in by `build.rs` at compile time (local builds ask git; falls back to `"unknown"`). Answers "which build is this app running?" — e.g. when a desktop shell predates a daemon fix.

## Related

- [`get-health.md`](get-health.md) — liveness + credential check.
- [`../cloud-api/get-info.md`](../cloud-api/get-info.md) — the cloud's twin.
- [`README.md`](README.md) — daemon endpoint index.
