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
- **A local `gitSha` may carry a `-dirty` suffix** (`4e77ed0ebefb-dirty`): HEAD's SHA plus uncommitted tracked changes, i.e. the binary holds code that exists nowhere in git. Deployed builds are never dirty (they're built from a clean CI checkout).
- **The stamp is re-baked whenever local code moves** — a new commit, a branch switch, or an edit under `crates/savi-cloud/src` or `crates/savi-core/src` (`build.rs` watches git HEAD, the current ref, and both source trees). Before SV-30 it emitted only `rerun-if-env-changed`, which *disables* cargo's default package-file tracking, so a dev binary could report a SHA from days earlier — and did, wasting diagnosis time on two field reports. If this endpoint and `git rev-parse HEAD` disagree now, the process really is running an old binary: restart it.
- `/v2/health` stays a bare `ok` — Cloud Run and CI probe it; keep it cheap and stable.

## Listening capabilities

`heardReceiptsV1: true` describes optional receipts on the legacy route;
`heardOnceV1: true` identifies the receipt-required `/v2/events/heard-once` route.
Durable native uploads must use the latter path and persist that requirement;
never downgrade queued uploads to the legacy endpoint after rollback.

## Related

- [`get-health.md`](get-health.md) — the liveness probe this deliberately does not replace.
- [`README.md`](README.md) — endpoint index.

## Heard receipt capability

Receipt-aware builds include `capabilities.heardReceiptsV1: true`. A native
journal client verifies this before moving queued listens into cloud uploads.
Absent/false or a failed probe means retain locally and retry the capability
check later; accepting an `eventId` field alone is not proof of support.
Native capture itself remains local and works offline. This is a rollout gate,
not a transaction guarantee across a mixed-version deployment: route all traffic
to the receipt-aware release before enabling uploads. A rollback below this
capability must first disable receipt-dependent producers, as documented for
`POST /v2/events/heard`.
