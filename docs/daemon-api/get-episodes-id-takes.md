# `GET /v2/episodes/{id}/takes`

> List an episode's accumulated capture takes, in priority order, with coverage and enabled state.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/takes.rs::get_takes`

## Request

Path params:

| Param | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | The deliverable library id (`<show>/<episode>`). Must pass `valid_id` (≤ one `/`, no traversal), and a take store must exist for it. |

Query params: None. Body: None.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `TakesResponse` (below). |
| `400 Bad Request` | Invalid episode id. |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | Episode has no take store (`{ "error": "episode '<id>' has no take store" }`) — e.g. legacy/ingested single-file episodes. |
| `500 Internal Server Error` | Store read failure. |

`TakesResponse` (`crates/savi-daemon/src/http/takes.rs`):

| Field | Type | Notes |
| --- | --- | --- |
| `libraryId` | string | The deliverable id (`<show>/<episode>`). |
| `episodeMaxMs` | integer (i64) | Furthest media-time any take reaches — natural width for a coverage bar. |
| `takes` | array of `TakeView` | Priority order; index 0 wins overlaps. |

`TakeView`:

| Field | Type | Notes |
| --- | --- | --- |
| `takeId` | string | e.g. `take-0001`. |
| `createdAtMs` | integer (i64) | Capture finish time (ms since epoch), display only. |
| `durationMs` | integer (i64) | Furthest media-time this take reaches. |
| `coveredRanges` | array of `[i64, i64]` | Merged, disjoint media-time `(start, end)` ranges this take has audio for. |
| `enabled` | boolean | Whether this take is included in the rebuilt deliverable. |

```json
{ "libraryId": "My Show/Ep 1", "episodeMaxMs": 2100000, "takes": [ { "takeId": "take-0001", "createdAtMs": 1718000000000, "durationMs": 1200000, "coveredRanges": [[0, 1200000]], "enabled": true } ] }
```

## Behaviour

Resolves the take store via `EpisodeStore::find_by_library_id` (scans `.episodes/*/episode.json` for the matching `libraryId`), then reads every take record in priority order. Read-only — no rebuild, no event rows.

## Related

- [`POST /v2/episodes/{id}/takes/select`](./post-episodes-id-takes-select.md) — reorder/enable then rebuild
- [`DELETE /v2/episodes/{id}/takes/{takeId}`](./delete-episodes-id-takes-takeid.md) — remove a take then rebuild
- [`GET /v2/episodes/{id}/takes/{takeId}/audio`](./get-episodes-id-takes-takeid-audio.md) — preview one take's audio
- [`POST /v2/capture/finish`](./post-capture-finish.md) — how takes are created
