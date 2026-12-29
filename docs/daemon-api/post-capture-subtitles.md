# `POST /v2/capture/subtitles`

> Attach the full subtitle track (content + format) to an in-flight capture session.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/capture_transcript.rs::post_capture_subtitles`

## Request

Path params: None. Query params: None.

JSON body (`CaptureSubtitlesBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `captureId` | string | Yes | The session id from `/v2/capture/start`. |
| `playbackGeneration` | string | When opted in | Value returned by the start that issued this request. |
| `content` | string | Yes | The full subtitle file content. |
| `format` | string | Yes | Must be `"srt"` or `"vtt"`; any other value is rejected with `400`. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ "ok": true }`. |
| `400 Bad Request` | Unsupported `format` (`{ "error": "unsupported format '<other>'" }`). |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | Unknown `captureId` (`{ "error": "unknown capture session" }`). |
| `409 Conflict` | The request identifies a different account from the live capture owner. |
| `409 Conflict` | The generation is stale or missing for an opted-in capture. The current capture is unaffected. |
| `500 Internal Server Error` | Manifest write failure. |

```json
{ "ok": true }
```

## Behaviour

Verified writes must match the live capture's account and sync server. A token refresh for the same account keeps ownership. If an offline or LAN-only write arrives without verified ownership, the capture can continue locally and becomes ineligible for automatic Drive sync.


Validates the format, then `CaptureManager::set_subtitles_from` stores `(content, format)` on the in-memory session and rewrites the session `manifest.json`. The subtitle track is required for `/v2/capture/finish` (which errors `NoSubtitles` without it) — it provides the per-line time windows that condense filters against, and it's what `clip_line_from_live_capture` uses to mine audio mid-recording. No event rows written.

## Related

- [`POST /v2/capture/start`](./post-capture-start.md) — obtain the `captureId`
- [`POST /v2/capture/finish`](./post-capture-finish.md) — requires subtitles to be set
- [`POST /v2/episode/transcript`](./post-episode-transcript.md) — store the full track without a recording session (e.g. hover-only mining)
