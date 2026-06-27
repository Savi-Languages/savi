# `POST /v1/capture/finish`

> Finish a capture: stitch its segments into one media-time-true take, append it to the episode store, and rebuild the condensed deliverable.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-server, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-server/src/lib.rs::post_capture_finish`

## Request

Path params: None. Query params: None.

JSON body (`CaptureFinishBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `captureId` | string | Yes | The session id from `/v1/capture/start`. The session is removed from the registry (taken) by this call. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body with the finish output (below). |
| `400 Bad Request` | `NoSubtitles` (no subtitles set) or `NoSegments` (no usable audio segments), or a segment rate outside 0.5–2.0 (`RateOutOfRange`). |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | Unknown `captureId`. |
| `500 Internal Server Error` | ffmpeg / condense / IO / manifest failure during stitch. |

| Field | Type | Notes |
| --- | --- | --- |
| `episodeId` | string | The **library id** of the finished episode (`<show>/<episode>`), NOT the platform id sent to `start`. This is what the library API now addresses the episode by. |
| `segmentsStitched` | integer | Distinct segments that contributed at least one clip to this take. |
| `totalLines` | integer | Lines kept in the rebuilt sidecar. |
| `keptDurationMs` | integer | Duration of the condensed deliverable audio. |

```json
{ "episodeId": "My Show/Captured", "segmentsStitched": 2, "totalLines": 312, "keptDurationMs": 845000 }
```

## Behaviour

`CaptureManager::take` removes the session; `capture::finish_session` runs off the request thread (`spawn_blocking`). It measures each segment's true audio length with ffmpeg (`-f null`, since MediaRecorder webm headers lie about duration), plans the stitch with **first-listen-wins** overlap resolution (replays of a line you paused-and-repeated don't double the audio), and stitches to one media-time-true take encoded to AAC. That take is appended (lowest priority) to the durable per-episode store at `<library>/.episodes/<captureId>/`, then `rebuild_deliverable` re-cuts `<library>/<show>/<episode>.m4a` + `.sidecar.json` from all enabled takes (covered-range filtering drops un-captured lines). The `.capture/<id>` working dir is deleted at the end. No event rows written.

## Related

- [`POST /v1/capture/start`](./post-capture-start.md) / [`chunk`](./post-capture-chunk.md) / [`subtitles`](./post-capture-subtitles.md) — the rest of the capture pipeline
- [`GET /v1/episodes/{id}/takes`](./get-episodes-id-takes.md) — list the accumulated takes
- [`POST /v1/episodes/{id}/takes/select`](./post-episodes-id-takes-select.md) — reorder/enable then rebuild
- [`POST /v1/ingest`](./post-ingest.md) — the manual single-file equivalent
