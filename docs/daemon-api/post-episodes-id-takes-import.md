# `POST /v2/episodes/{id}/takes/import`

> New here? See the [concepts primer](../README.md).

> Merge a synced (cloud) deliverable back into the local take store. The audio-sync client calls this when the cloud's audio for an episode **differs** from the local build — i.e. an earlier watch session was uploaded and its local artifacts deleted ([`DELETE /v2/episodes/{id}`](./delete-episodes-id.md)), and a NEW capture of the same episode now exists locally. The condensed audio is reconstructed into a media-time-true take via the sidecar's span map, appended at **lowest priority** (locally-captured audio wins overlaps; the import fills the gaps), and the deliverable is rebuilt. Coverage therefore only ever **expands** across sessions and devices — watching half an episode per day converges on the full episode.

- **Surface:** daemon (savi-daemon)
- **Auth:** LAN token or owner JWT (standard daemon auth)
- **Handler:** `crates/savi-daemon/src/lib.rs::post_take_import`

## Request

Path params: `id` — the library-relative episode id (`Show/Ep` or flat), percent-encoded (`Show%2FEp`). Must have a local take store (a new capture creates one) — the import merges INTO local state, it does not create episodes (that's [`restore`](./post-episodes-id-restore.md)).

JSON body (audio rides as base64 — the body limit on this route is 96 MiB):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `sidecarJson` | string | Yes | The synced sidecar's exact text — its `spans` (source↔condensed map) drive the reconstruction. |
| `audioBase64` | string | Yes | The synced condensed `.m4a`, standard base64. |
| `sourceMd5` | string | Yes | The remote audio file's MD5 (Drive's `md5Checksum`) — the idempotency key. |
| `createdAtMs` | number | No | Wall-clock time of the remote copy (take-ordering display); now if absent. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true, "alreadyImported": false, "takeId": "take-0002", "coveredMs": 123000 }` — or `{ "ok": true, "alreadyImported": true }` when this `sourceMd5` was imported before (nothing re-done). |
| `400 Bad Request` | Invalid id, unparseable sidecar, or non-base64 audio. |
| `404 Not Found` | No local take store for this id — nothing to merge into. |
| `409 Conflict` | A capture session is open for this episode; retry after it finishes. |
| `500 Internal Server Error` | Reconstruction/rebuild (ffmpeg) failure. Nothing is deleted. |

## Behaviour

Reconstruction is the inverse of condense as far as dialogue goes: each sidecar span's condensed stretch is cut out and re-placed at its original source time (`episode_store::reconstruct_media_true`). Unsubtitled gaps were dropped at condense time and stay dropped — which loses nothing, since the rebuilt deliverable is re-condensed anyway. The reconstructed take is a real take: it shows in the takes dashboard and participates in ordering/enable/delete like any other, and is stamped with `sourceMd5` so a later sync cycle can't import the same remote file twice.

The client-side trigger lives in the desktop's Drive sync loop (`apps/desktop/src/driveSync.ts`): cloud audio md5 ≠ local audio md5 → download cloud audio + sidecar → import here → re-read the sync-manifest → upload the merged build. On any merge failure the client **stops before uploading** — uploading past a failed merge would replace cloud audio this device doesn't have.

## Related

- [`DELETE /v2/episodes/{id}`](./delete-episodes-id.md) — the post-upload local deletion that makes this merge necessary
- [`POST /v2/episodes/{id}/restore`](./post-episodes-id-restore.md) — full local re-creation on Drive disconnect (no store, no merge)
- [`GET /v2/episodes/{id}/takes`](./get-episodes-id-takes.md) — where the imported take appears

## Local diagnostics

This operation records local save/rebuild/cleanup diagnostics; see [capture diagnostics](../capture-diagnostics.md). Request and response contracts are unchanged.

A matching `englishSubtitles` companion in the imported sidecar is adopted before rebuilding when the local episode has none. Metadata retention during Drive sync also uses [the independent English retention route](post-episodes-id-english-subtitles.md), since matching audio or redundant coverage can skip take import.
