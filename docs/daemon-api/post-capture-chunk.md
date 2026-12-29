# `POST /v2/capture/chunk`

> Append one MediaRecorder audio chunk to a capture session's media-time-keyed segment.

> **Legacy (extension ≤ 0.6.x tab capture).** SV-18 moved audio recording into the daemon's own tap; current extensions send [`playback-state`](./post-capture-playback-state.md) segment cuts instead of chunks. This route stays for old-extension compatibility — a session started WITHOUT the `audio` field never arms the daemon tap, so chunked and tap audio can't double.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/capture_playback.rs::post_capture_chunk`

## Request

Path params: None.

Query params (`CaptureChunkQuery`):

| Param | Type | Required | Notes |
| --- | --- | --- | --- |
| `captureId` | string | Yes | The session id from `/v2/capture/start`. |
| `segmentId` | string | Yes | Segment this chunk belongs to. A new `segmentId` starts a new segment; chunks with an existing one append. |
| `mediaTimeMs` | integer (i64) | No (defaults `0`) | Media-time offset of the segment start. Read from the FIRST chunk of a segment; ignored on appends. |
| `rate` | float (f32) | No (defaults `1.0`) | Playback rate the segment was recorded at. Read from the first chunk; ignored on appends. (Rates outside 0.5–2.0 are rejected later, at finish, not here.) |
| `token` | string | No | Auth token via query; consumed by the auth middleware and tolerated here. |

**Body:** raw bytes (`audio/webm` from MediaRecorder, or any ffmpeg-readable container) — NOT JSON. The route raises the body limit to **32 MiB** (`DefaultBodyLimit::max(32 * 1024 * 1024)`) for this endpoint only.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ bytes }` — bytes written this call. |
| `400 Bad Request` | Body exceeds the 32 MiB limit (axum `DefaultBodyLimit`). |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | Unknown `captureId` (`{ "error": "unknown capture session" }`). |
| `409 Conflict` | The request identifies a different account from the live capture owner. |
| `409 Conflict` | This capture does not accept legacy audio chunks. Start in legacy chunk mode by omitting both `audio` and `requirePlaybackGeneration`. |
| `500 Internal Server Error` | Disk write / manifest write failure. |

```json
{ "bytes": 65536 }
```

## Behaviour

Verified writes must match the live capture's account and sync server. A token refresh for the same account keeps ownership. If an offline or LAN-only write arrives without verified ownership, the capture can continue locally and becomes ineligible for automatic Drive sync.


Delegates to `CaptureManager::append_chunk_from` (`crates/savi-daemon/src/capture/manager_audio.rs`). The first chunk of a `segmentId` creates the segment (recording its `mediaTimeMs` + `rate`) and a `.webm` file under the working dir; later chunks open it `append` and add bytes. Since 0.44.6 the file is named by the segment's **generation-namespaced key** (`g<N>-<segmentId>.webm`, verbatim on generation 0) so a resumed session's `s0` cannot append into the previous run's file — see [`playback-state`](./post-capture-playback-state.md#segment-ids-are-namespaced-per-resume-0446). The session's `manifest.json` is rewritten atomically after every chunk so a daemon restart recovers the exact byte/rate/media-time state (the `.webm` bytes themselves were never lost). Wall-clock never enters the timeline math — each segment is placed at its media-time offset at finish, so pauses/replays can't desync audio from subtitle timestamps. No event rows written.

**No idempotency key — retry safety is the caller's job.** Unlike the UUID-idempotent event endpoints (`events/heard`, `events/flag`), a chunk has nothing to dedupe on: every call simply appends its bytes to the segment file. A retried or duplicated chunk therefore appends those bytes **again**, corrupting the segment with a duplicate stretch. The caller must not retry a chunk it can't confirm failed; on an ambiguous failure, start a **new `segmentId`** rather than resending into the old one.

## Related

- [`POST /v2/capture/start`](./post-capture-start.md) — obtain the `captureId`
- [`POST /v2/capture/subtitles`](./post-capture-subtitles.md) — attach the subtitle track
- [`POST /v2/capture/finish`](./post-capture-finish.md) — stitch the segments into a take
