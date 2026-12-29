# `POST /v2/ingest`

> Manual (M1) episode ingest: condense a subtitle file + audio file into a library episode (`<id>.m4a` + sidecar).

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/ingest.rs::post_ingest`

## Request

Path params: None. Query params: None.

JSON body (`IngestBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `episodeId` | string | Yes | Library file stem the deliverable is written under (e.g. `ep1`). |
| `subtitlePath` | string (path) | Yes | Local filesystem path to the subtitle file. |
| `audioPath` | string (path) | Yes | Local filesystem path to the audio file. Assumed to cover the whole subtitle track (no covered-range filtering — every line is kept). |
| `title` | string \| null | No | Patched into the sidecar after condense. |
| `lang` | string \| null | No | Patched into the sidecar; defaults to the daemon's `default_lang` when omitted. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body with the condense output (below). |
| `400 Bad Request` | Condense failed (bad subtitle/audio). Body: `{ "error": "condense: <message>" }`. |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | Sidecar not found when re-reading it to patch metadata. |
| `500 Internal Server Error` | Ingest task join / sidecar rewrite failure. |

| Field | Type | Notes |
| --- | --- | --- |
| `audioPath` | string | Path of the written condensed `<id>.m4a`. |
| `sidecarPath` | string | Path of the written `<id>.sidecar.json`. |
| `totalLines` | integer | Lines kept in the sidecar. |
| `keptDurationMs` | integer | Duration of the condensed (dialogue-only) audio. |
| `sourceDurationMs` | integer | Duration of the source audio. |

```json
{ "audioPath": "…/ep1.m4a", "sidecarPath": "…/ep1.sidecar.json", "totalLines": 312, "keptDurationMs": 845000, "sourceDurationMs": 1620000 }
```

## Behaviour

`condense::condense` runs off the request thread (`spawn_blocking`) and uses ffmpeg to cut the dialogue-only audio and emit the sidecar. Because the supplied audio covers the whole track, no covered-range filtering is applied (every line survives). After condense, the handler reads the freshly written sidecar, patches `title`/`lang` (condense doesn't know them), and rewrites it (read-modify-write). This is the legacy/manual path; capture-driven episodes go through `/v2/capture/finish` and the multi-take store instead.

## Related

- [`POST /v2/capture/finish`](./post-capture-finish.md) — the capture-driven equivalent (appends a take + rebuilds)
- `../database/` — ingest writes no event rows; it produces library files only
