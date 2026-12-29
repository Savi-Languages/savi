# `GET /v2/info`

> Build identification: the global semver, git SHA, and build timestamp of the running daemon.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** LAN token or owner JWT, like every daemon route (loopback is not a trust boundary)
- **Handler:** inline in `crates/savi-daemon/src/http/router.rs::build_router`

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

A local `gitSha` may carry a **`-dirty`** suffix, meaning the binary contains uncommitted changes. The stamp is re-baked whenever local code moves — new commit, branch switch, or an edit under `crates/savi-daemon/src` or `crates/savi-core/src` — so a disagreement with `git rev-parse HEAD` genuinely means the running process is stale (restart it). See the [cloud twin](../cloud-api/get-info.md) for why that guarantee needed fixing in SV-30.

## Related

- [`get-health.md`](get-health.md) — liveness + credential check.
- [`../cloud-api/get-info.md`](../cloud-api/get-info.md) — the cloud's twin.
- [`README.md`](README.md) — daemon endpoint index.
