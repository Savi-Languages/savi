# `POST /v2/capture/subtitles`

> Attach the full subtitle track (content + format) to an in-flight capture session.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/lib.rs::post_capture_subtitles`

## Request

Path params: None. Query params: None.

JSON body (`CaptureSubtitlesBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `captureId` | string | Yes | The session id from `/v2/capture/start`. |
| `content` | string | Yes | The full subtitle file content. |
| `format` | string | Yes | Must be `"srt"` or `"vtt"`; any other value is rejected with `400`. |

Optional `english` object: `{content, format, language, provider, sourceId, trackId, sourceOffsetMs}`. `format` is SRT/VTT; language is English, provider Netflix/YouTube, sourceId the platform episode identity, and trackId a bounded opaque identifier (never a download URL). English times remain in platform time; `sourceOffsetMs` records any primary display offset. Capture acquisition only supplies authored, non-CC English from the same verified platform source.

English is bound to the exact accepted primary cues. Its failure is optional: primary recording continues and `englishAccepted` is false. Omitting it preserves a matching saved companion; shortened replacements cannot erase a richer track. Late submissions after finish return unknown-session. The companion is persisted with the episode and embedded as `englishSubtitles` in its deliverable sidecar, so existing Drive upload/restore carries it.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ "ok": true, "accepted": true, "englishAccepted": null }`; `accepted: false` preserves a prior track. |
| `400 Bad Request` | Invalid/unparseable track or unsupported `format` (`{ "error": "unsupported format '<other>'" }`). |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | Unknown `captureId` (`{ "error": "unknown capture session" }`). |
| `500 Internal Server Error` | Manifest write failure. |

```json
{ "ok": true, "accepted": true, "englishAccepted": null }
```

## Behaviour

Validates the format, then processes subtitle parsing and store-lock waits off the async request thread with `spawn_blocking`. `CaptureManager::set_subtitles` stores `(content, format)` on the in-memory session and rewrites the session `manifest.json`. The subtitle track is required for `/v2/capture/finish` (which errors `NoSubtitles` without it) — it provides the per-line time windows that condense filters against, and it's what `clip_line_from_live_capture` uses to mine audio mid-recording. Unrelated or severely shortened replacement tracks are retained best-effort in bounded local history instead of overwriting episode subtitles. Genuine full-track growth and consistent timing offsets are accepted. The guard compares parsed text/timing evidence; it cannot establish identity for the first track without a prior reference. Rejections return `accepted: false` and persist local capture diagnostics. No learning event rows are written.

## Related

- [`POST /v2/capture/start`](./post-capture-start.md) — obtain the `captureId`
- [`POST /v2/capture/finish`](./post-capture-finish.md) — requires subtitles to be set
- [`POST /v2/episode/transcript`](./post-episode-transcript.md) — store the full track without a recording session (e.g. hover-only mining)
