# `POST /v2/episodes/{id}/restore`

> New here? See the [concepts primer](../README.md).

> Write a Drive-synced episode back onto local disk — the inverse of [`DELETE /v2/episodes/{id}`](./delete-episodes-id.md). Used when the user **disconnects Google Drive**: the files stay in their Drive but the app loses access after the token is revoked, so the client downloads each synced episode from Drive and restores it here first. The restored episode is a flat deliverable (no take store — the takes were deleted at upload time), so it behaves like a legacy ingest: listable, playable, but not re-condensable.

- **Surface:** daemon (savi-daemon)
- **Auth:** LAN token or owner JWT (standard daemon auth)
- **Handler:** `crates/savi-daemon/src/http/sync_restore.rs::post_restore`

## Request

Path params: `id` — the library-relative episode id (`Show/Ep` or flat), percent-encoded (`Show%2FEp`).

JSON body (audio rides as base64 — the body limit on this route is 96 MiB):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `sidecarJson` | string | Yes | The sidecar file's exact text. Validated as a `Sidecar` before anything is written; written verbatim. |
| `audioBase64` | string | Yes | The condensed `.m4a`, standard base64. |
| `recapBase64` | string | No | The recap reel `.m4a`, base64, if the episode had one. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true, "episodeId": "Show/Ep1" }`. |
| `400 Bad Request` | Invalid id, unparseable sidecar, or non-base64 audio/recap. Nothing is written. |
| `409 Conflict` | The local episode belongs to a different sync account, or the desktop has different local files without a verified owner. Nothing is written. |
| `500 Internal Server Error` | Filesystem write failure. |

## Behaviour

Writes `<id>.m4a` (+ `.recap.m4a` if provided) then the sidecar **last** — the library lists by sidecar presence, so a mid-write failure never surfaces a half-written episode. Creates the `<show>/` directory as needed. An existing take store with a sync owner can only be updated by that verified account. On desktop, an unowned local copy can be completed with missing files or restored again with identical bytes. A conflict leaves the local recording intact and the Drive disconnect flow keeps the connection. No take store is created.

## Related

- [`DELETE /v2/episodes/{id}`](./delete-episodes-id.md) — the operation this reverses
- [`GET /v2/episodes/{id}/sync-manifest`](./get-episodes-id-sync-manifest.md) — the file inventory a synced episode came from
