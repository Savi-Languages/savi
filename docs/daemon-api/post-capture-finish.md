# `POST /v2/capture/finish`

> Finish a capture: stitch its segments into one media-time-true take, append it to the episode store, and rebuild the FULL-audio deliverable (every audibly captured millisecond; dialogue-only condensing is a play-time choice in the player since 0.36.0).

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/lib.rs::post_capture_finish`

## Request

Path params: None. Query params: None.

JSON body (`CaptureFinishBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `captureId` | string | Yes | The session id from `/v2/capture/start`. The session is removed from the registry (taken) by this call. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body with the finish output (below) — or the **transcript-only** body when the session had subtitles but no usable audio (SV-18). |
| `400 Bad Request` | `NoSubtitles` (no subtitles set — nothing to store at all), or a segment rate outside 0.5–2.0 (`RateOutOfRange`). |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | Unknown `captureId`. |
| `500 Internal Server Error` | ffmpeg / condense / IO / manifest failure during stitch. |

Normal (audio) finish:

| Field | Type | Notes |
| --- | --- | --- |
| `episodeId` | string | The **library id** of the finished episode (`<show>/<episode>`), NOT the platform id sent to `start`. This is what the library API now addresses the episode by. |
| `segmentsStitched` | integer | Distinct segments that contributed at least one clip to this take. |
| `totalLines` | integer | Lines kept in the rebuilt sidecar. |
| `keptDurationMs` | integer | Duration of the deliverable audio (since 0.36.0 the full audible capture, not a dialogue-only cut). |
| `coveredMs` | integer | Milliseconds of the episode timeline this session's segments covered — what was actually watched-and-taped, before condensing (0.45.5). |
| `condenseWarning` | string \| null | Non-null when the kept audio is absurdly small for `coveredMs` (`capture::suspicious_condense` — e.g. a 24-minute watch that condensed to 3 seconds, the mark of a tap that died mid-capture). The finish still succeeded; clients should `console.error` this so the person watching sees it (0.45.5). |

```json
{ "episodeId": "My Show/Captured", "segmentsStitched": 2, "totalLines": 312, "keptDurationMs": 845000, "coveredMs": 2520000, "condenseWarning": null }
```

Transcript-only finish (SV-18 — audio recording off/unavailable, or nothing captured):

| Field | Type | Notes |
| --- | --- | --- |
| `transcriptOnly` | bool | Always `true` on this branch. |
| `totalLines` | integer | Parsed line count of the stored subtitle track. |

```json
{ "transcriptOnly": true, "totalLines": 312 }
```

## Behaviour

The capture-audio engine is stopped first (closing and size-reporting any open wav segment), then `CaptureManager::take` removes the session; `capture::finish_session` runs off the request thread (`spawn_blocking`). It measures each segment's true audio length with ffmpeg (`-f null`, since MediaRecorder webm headers lie about duration — wav and webm segments are treated identically), plans the stitch with **first-listen-wins** overlap resolution (replays of a line you paused-and-repeated don't double the audio), and stitches to one media-time-true take encoded to AAC. That take is appended (lowest priority) to the durable per-episode store at `<library>/.episodes/<captureId>/`, then `rebuild_deliverable` re-cuts `<library>/<show>/<episode>.m4a` + `.sidecar.json` from all enabled takes (covered-range filtering drops un-captured lines). The `.capture/<id>` working dir is deleted at the end. No event rows written.

**Transcript-only fallback (SV-18).** When the session has subtitles but zero measurable audio segments (audio recording toggled off, tap unavailable, or nothing arrived), the finish stores the subtitle track at `<library>/.episodes/<safe(episodeId)>/subtitles.<fmt>` — exactly where [`POST /v2/episode/transcript`](./post-episode-transcript.md) writes — so the episode gist and watch-time encounters still work, cleans up the working dir, and returns `{ transcriptOnly, totalLines }` instead of failing with `NoSegments`.

**Suspicious finishes are announced too (0.45.5).** A finish that succeeds mechanically while keeping almost nothing (see `condenseWarning` above) raises a `CaptureWarning` — logged to stderr and relayed by the desktop shell to the webview, which `console.error`s the human line and sends a `capture_warning` analytics event (code + numbers only, no titles). Not a dialog: nothing needs the user's hand, it needs their attention. The related mid-capture detector (`silence_watch`, 0.45.5) also raises a real fault when a tap that WAS audible delivers five unbroken minutes of digital silence.

**Write failures are announced, not just returned (0.44.10).** A `500` here means the recording is over and the episode did not reach the library — and the only client is a browser tab the user may already have closed. Both this path and the recorder's own failed writes (disk full, library unwritable) raise a `CaptureFault`, which the desktop shell shows as a native error dialog and a bouncing dock icon. Rate-limited to one per minute in the daemon: a full disk fails every write, and the tap delivers audio continuously. A headless daemon only logs.

**Orphan auto-finish.** The extension finishes captures on explicit stop, tab close, next-episode navigation, and video teardown — but a browser **quit/crash/sleep** sends nothing. The daemon therefore runs the exact same finish for any session with no activity (ops, chunks, subtitle batches, or watched-line events — the steady heartbeat during real watching) for **90 minutes**, checked every 5 minutes (`lib.rs::sweep_orphan_captures`). A session that can't finish (empty) is still released so it can never block audio sync; its working dir stays on disk for a future resume. A stale extension's next ops get [`sessionGone`](./post-capture-playback-state.md) and restart the capture — the takes merge, so the auto-finish costs nothing.

## Related

- [`POST /v2/capture/start`](./post-capture-start.md) / [`playback-state`](./post-capture-playback-state.md) / [`chunk`](./post-capture-chunk.md) / [`subtitles`](./post-capture-subtitles.md) — the rest of the capture pipeline
- [`GET /v2/episodes/{id}/takes`](./get-episodes-id-takes.md) — list the accumulated takes
- [`POST /v2/episodes/{id}/takes/select`](./post-episodes-id-takes-select.md) — reorder/enable then rebuild
- [`POST /v2/ingest`](./post-ingest.md) — the manual single-file equivalent
