# `DELETE /v2/episodes/{id}`

> New here? See the [concepts primer](../README.md).

> The audio-sync **ack**: the client verified every uploaded file's `md5Checksum` in the user's Drive against the [sync-manifest](./get-episodes-id-sync-manifest.md), so ALL local artifacts go — deliverable `.m4a`, sidecar, recap, and the whole `.episodes/<captureId>/` take store (plus the show folder if that emptied it). **After this, the user's Drive holds the only copy.** Destructive by contract — callers must verify first. A later re-capture of the same episode is safe: the sync loop [merges the cloud copy back in as a take](./post-episodes-id-takes-import.md) before uploading, so coverage only ever expands. One case is refused without `?force=true` — a store with a **disabled** take; see below.

> **Also the user-facing delete.** SV-22 wires this to a per-episode control in the episode list — a dim icon that arms on first click and commits on a second, disarming after four seconds. A `409` (capture still open) surfaces to the user rather than being swallowed.
>
> This route is still **local-only** by contract. The UI deletes the Drive copy too, but that half is the CLIENT's: it moves the episode's Drive files to the user's trash via the Drive API, because the daemon holds no cloud credential and never makes outbound requests. Order is local-then-cloud on purpose — if the Drive half fails the row is still listed (from the cloud) and can be retried, whereas trashing the cloud copy first and failing locally would let the sync loop re-upload and silently undo the delete.

- **Surface:** daemon (savi-daemon)
- **Auth:** LAN token or owner JWT (standard daemon auth)
- **Handler:** `crates/savi-daemon/src/lib.rs::delete_episode` → `episode_store::delete_episode_artifacts`

## Request

Path params: `id` — the library-relative episode id, percent-encoded. No body.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true, "deleted": ["DelShow/Ep1.m4a", "DelShow/Ep1.sidecar.json", ".episodes/netflix_81234", …] }` — the library-relative paths actually removed. |
| `400 Bad Request` | Invalid id (traversal guard). |
| `404 Not Found` | Nothing exists under this id (also the answer to a repeated delete). |
| `409 Conflict` | A capture session is open for this episode (`{ "error": "capture in progress for '<id>'" }`) — retry after it finishes. |

## Behaviour

- Missing individual artifacts are skipped, not errors — a crash between a partial upload cycle and re-delete converges.
- After deletion the episode id (`Show/Ep`) returns to the free pool and may be assigned to a different episode later; cloud-side identity therefore keys on `captureId` (see the [sync-manifest](./get-episodes-id-sync-manifest.md)).
- A file being **played** while deleted keeps serving from its open file descriptor (POSIX unlink); the next request 404s and the UI falls back to the Drive copy.
- Consequence for recap: with the deliverable gone, `POST /v2/episodes/{id}/recap` can no longer rebuild — the UI hides recap-building for Drive-sourced episodes (the existing reel, if any, was uploaded).

## Related

- [`GET /v2/episodes/{id}/sync-manifest`](./get-episodes-id-sync-manifest.md) — the verification data that must precede this call
- [`DELETE /v2/episodes/{id}/takes/{takeId}`](./delete-episodes-id-takes-takeid.md) — single-take deletion (dashboard), unrelated to sync

## `?force=true` — and what a store is protected FROM (0.32.1, revised 0.44.8)

Without `force`, this refuses with **409** when any take is **disabled**.

What syncs to Drive is the finished **deliverable**, rebuilt from the *enabled*
takes. So for a fully-enabled store the deliverable already holds everything
audible, and reclaiming costs only the ability to re-cut the episode later.

A **disabled** take is different in kind: it is a decision recorded nowhere
else. The deliverable is precisely the version *without* it, so the cloud copy
can neither say what was excluded nor let the user put it back.

| caller | force | why |
| --- | --- | --- |
| the audio-sync ack (`driveSync`) | **no** | reclaims a fully-enabled store; never discards an explicit exclusion |
| the user's delete button | **yes** | they asked for the episode to be gone |

**Why this changed.** 0.32.1 refused whenever the store had **more than one
take**, after a two-take episode's takes view 404'd mid-reorder because the sync
loop had removed the store underneath it. The guard was right about the danger
and wrong about the test for it: in a real library *every* episode drifts past
one take, so nothing was ever reclaimed — 500 MB of stores sat beside a fully
synced cloud copy, and the cycle reported neither success nor failure. (Made
worse by a merge-back bug that manufactured extra takes; fixed in 0.44.7.)

A later re-watch is not stranded by reclaiming. The sync loop imports the cloud
deliverable back as a take before uploading (see
[`takes/import`](./post-episodes-id-takes-import.md)), so a re-captured episode
merges with what is already in Drive and coverage only expands.

## Local diagnostics

This operation records local save/rebuild/cleanup diagnostics; see [capture diagnostics](../capture-diagnostics.md). Request and response contracts are unchanged.
