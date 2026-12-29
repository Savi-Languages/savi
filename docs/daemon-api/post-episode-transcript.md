# `POST /v2/episode/transcript`

> Store an episode's full subtitle track without a recording session, so episode-gist context works for hover-only mining.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/capture_transcript.rs::post_episode_transcript`

## Request

Path params: None. Query params: None.

JSON body (`EpisodeTranscriptBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `episodeId` | string | Yes | Platform-stable episode id (same value the capture uses). Rejected if empty/whitespace. |
| `content` | string | Yes | The full subtitle track. Rejected if empty/whitespace. |
| `format` | string \| null | No | Subtitle format; allowlisted to `"vtt"`, `"ass"`, or `"srt"` (anything else, or omitted, falls to `"srt"`). The allowlist prevents a hostile value escaping the episode dir. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ "ok": true }`. |
| `400 Bad Request` | `episodeId` or `content` empty (`{ "error": "episodeId required" }` / `"content required"`). |
| `401 Unauthorized` | Missing/wrong token. |
| `409 Conflict` | The stored capture belongs to a different sync account or the request cannot verify its owner. The captured track is kept. |
| `500 Internal Server Error` | Transcript task / write failure. |

```json
{ "ok": true }
```

## Behaviour

Writes the track to `<library>/.episodes/<safe(episodeId)>/subtitles.<ext>` off the request thread (`spawn_blocking`), creating the dir as needed. This is exactly where `episode_transcript(...)` reads from when computing the episode gist for `/v2/segment`, `/v2/explain`, and `/v2/anki/mine` — so the whole-episode scene lens works even when the user only hover-mines and never records. Repeat uploads of the same track keep the gist cache key. The route shares the capture lock and checks the recorded sync owner before replacing a captured track. The extension sends `currentSubtitles()` once per episode. No event rows written.

## Related

- [`POST /v2/capture/subtitles`](./post-capture-subtitles.md) — the recording-session equivalent
- [`POST /v2/segment`](./post-segment.md) / [`explain`](./post-explain.md) / [`anki/mine`](./post-anki-mine.md) — consumers of the stored transcript (episode gist)
