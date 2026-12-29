# `GET /v2/episodes/{id}/sync-manifest`

> New here? See the [concepts primer](../README.md).

> Everything the client's Drive-upload loop needs about one episode: the durable identity (`captureId`), the capture-activity signal, and per-file sizes + **MD5s** — Drive reports `md5Checksum` for uploads, so the client verifies the whole disk→webview→Drive chain byte-for-byte before asking the daemon to [delete](./delete-episodes-id.md). The daemon stays Drive-unaware: it serves bytes and checksums; all cloud I/O is the client's.

- **Surface:** daemon (savi-daemon)
- **Auth:** LAN token or owner JWT. Desktop Drive sync supplies its account JWT in `X-Savi-Account` alongside the LAN token.
- **Handler:** `crates/savi-daemon/src/http/sync_manifest.rs::get_sync_manifest`

## Request

Path params: `id` — the library-relative episode id (`Show/Ep` or flat), percent-encoded (`Show%2FEp`).

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The manifest (below). |
| `400 Bad Request` | Invalid id (traversal guard). |
| `404 Not Found` | No such episode (no sidecar). |

```json
{
  "episodeId": "SyncShow/Ep1",
  "captureId": "netflix_81234",
  "driveSyncEligible": true,
  "syncVersion": "cbe71e22f7c456c2f946c8c3042c707db5203e2e59fa092e87eb519ee18c712e",
  "lang": "ja",
  "title": "Ep 1",
  "capturing": false,
  "lastTakeAtMs": 1751801234567,
  "subtitlesFormat": "srt",
  "files": [
    { "kind": "audio",     "size": 11534336, "md5": "5eb63bbbe01eeed093cb22bb8f5acdc3", "sha256": "…" },
    { "kind": "sidecar",   "size": 48211,    "md5": "…" },
    { "kind": "recap",     "size": 2097152,  "md5": "…" },
    { "kind": "subtitles", "size": 60122,    "md5": "…" }
  ]
}
```

| Field | Notes |
| --- | --- |
| `captureId` | The **durable** episode identity (deterministic per real-world episode; never recycled, unlike the path-shaped `episodeId`, which returns to the free pool after deletion). Drive files are keyed on this. `null` for legacy flat ingests — the client substitutes `ingest:<episodeId>`. |
| `driveSyncEligible` | Whether the verified account matches the one recorded at capture time. Legacy recordings and recordings with mixed ownership stay in the local library. |
| `syncVersion` | Version of the verified capture and file contents. Automatic deletion supplies this version. It is null when the account is ineligible or a capture is active. |
| `files[].sha256` | Digest of the bytes the upload loop validates before sending them to Drive. |
| `capturing` | A capture session is open for this episode right now — do not sync. |
| `lastTakeAtMs` | Wall-clock time of the newest take (display/telemetry). The client no longer waits on it: a just-finished episode syncs immediately, because a later re-capture [merges the cloud copy back](./post-episodes-id-takes-import.md) instead of being clobbered by it. |
| `files[].kind` | `audio` (deliverable `.m4a`) \| `sidecar` (transcript JSON) \| `subtitles` (raw track, only with a take store) \| `recap` (reel, only if built). Missing artifacts are omitted, not errored. |
| `files[].md5` | Lowercase hex, streaming-computed per request off the request thread. |

Fetch each kind's raw bytes (md5 matches the manifest) from:

| `kind` | Bytes endpoint |
| --- | --- |
| `audio` | [`GET /v2/episodes/{id}/audio`](./get-episodes-id-audio.md) |
| `sidecar` | [`GET /v2/episodes/{id}/sidecar`](./get-episodes-id-sidecar.md) (raw — not the parsed `/v2/episodes/{id}`) |
| `subtitles` | [`GET /v2/episodes/{id}/subtitles`](./get-episodes-id-subtitles.md) |
| `recap` | [`GET /v2/episodes/{id}/recap/audio`](./get-episodes-id-recap-audio.md) |

## Related

- [`DELETE /v2/episodes/{id}`](./delete-episodes-id.md) — the post-verification ack
- [`GET /v2/episodes/{id}/subtitles`](./get-episodes-id-subtitles.md), [`GET /v2/episodes/{id}/audio`](./get-episodes-id-audio.md)
