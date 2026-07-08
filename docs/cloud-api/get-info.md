# `GET /v2/info`

> Build identification: the global semver, git SHA, and build timestamp of the running service.

> New here? See the [concepts primer](../README.md).

- **Surface:** cloud (savi-cloud)
- **Auth:** none (nothing user-specific; answers "what is deployed?" with one curl)
- **Handler:** `crates/savi-cloud/src/routes.rs::info`

## Request

No parameters.

## Response

| Status | Body |
| --- | --- |
| `200 OK` | build info JSON |

```json
{ "service": "savi-cloud", "version": "0.1.0", "gitSha": "a1b2c3d4e5f6", "builtAt": "2026-07-05T12:00:00Z" }
```

## Behaviour

- `version` is the **global semver** — the Cargo workspace version, synced from the root `package.json` across every component by `pnpm version:set` (`scripts/set-version.mjs`).
- `gitSha` / `builtAt` are baked in at compile time (`build.rs`). CI and `cloudbuild.yaml` pass the SHA as the `_GIT_SHA` substitution → Docker `GIT_SHA` build arg (the build context has no `.git`); local cargo builds ask git directly. Falls back to `"unknown"`, never empty.
- `/v2/health` stays a bare `ok` — Cloud Run and CI probe it; keep it cheap and stable.

## Related

- [`get-health.md`](get-health.md) — the liveness probe this deliberately does not replace.
- [`README.md`](README.md) — endpoint index.
