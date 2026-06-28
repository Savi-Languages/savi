# `POST /v2/capture/start`

> Start (or resume) a capture session for an episode the extension is recording.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/lib.rs::post_capture_start`

## Request

Path params: None. Query params: None.

JSON body (`CaptureStartBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `episodeId` | string | Yes | Platform-stable id the extension derives (e.g. `netflix:81932329`). NOT a library id — it may contain `:` and other characters `valid_id` rejects; only the trivially-empty case is rejected. |
| `show` | string \| null | No | Scraped page metadata; sets the output `<show>/<episode>` path at finish. |
| `title` | string \| null | No | Scraped episode title. |
| `lang` | string \| null | No | Episode language. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ captureId }`. |
| `400 Bad Request` | `episodeId` empty/whitespace. Body: `{ "error": "episodeId is required" }`. |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Working-dir / manifest write failure. |

| Field | Type | Notes |
| --- | --- | --- |
| `captureId` | string | Deterministic `safe(episodeId)` (path-unsafe chars collapse to `_`). The same `episodeId` always yields the same `captureId`, which is what makes resume work. |

```json
{ "captureId": "netflix_81932329" }
```

## Behaviour

Delegates to `CaptureManager::global(...).start(...)` (`crates/savi-daemon/src/capture.rs`). The working dir `<library>/.capture/<captureId>/` is created on every path. If a session for that id is already in memory, or a `manifest.json` exists on disk from a previous daemon process, the session is RESUMED (its existing segments/subtitles kept) rather than recreated — so re-starting the same episode appends. A fresh session writes its initial `manifest.json`. Subsequent `chunk`/`subtitles`/`finish` calls reference the returned `captureId`. No event rows written.

## Related

- [`POST /v2/capture/chunk`](./post-capture-chunk.md) — stream audio segment bytes
- [`POST /v2/capture/subtitles`](./post-capture-subtitles.md) — attach the subtitle track
- [`POST /v2/capture/finish`](./post-capture-finish.md) — stitch, append a take, rebuild the deliverable
- [`POST /v2/episode/transcript`](./post-episode-transcript.md) — store a full track without recording
