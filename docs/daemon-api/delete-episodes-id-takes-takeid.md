# `DELETE /v2/episodes/{id}/takes/{takeId}`

> Delete one capture take from an episode, then rebuild the condensed deliverable.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/takes.rs::delete_take`

## Request

Path params:

| Param | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | The deliverable library id (`<show>/<episode>`); must pass `valid_id` and have a take store. |
| `takeId` | string | Yes | Take to delete (e.g. `take-0001`). Must pass `valid_take_id` (≤ 64 chars, `[A-Za-z0-9_-]`). |

Query params: None. Body: None.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ ok, totalLines, keptDurationMs }` from the rebuild. |
| `400 Bad Request` | Invalid take/episode id; deleting the only take (`"can't delete the only take"`); or deleting the last enabled take (`"enable another take before deleting the last enabled one"`). |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | No take store for `id`, or unknown `takeId`. |
| `500 Internal Server Error` | ffmpeg / condense / rebuild failure. |

| Field | Type | Notes |
| --- | --- | --- |
| `ok` | boolean | Always `true` on success. |
| `totalLines` | integer | Lines in the rebuilt sidecar. |
| `keptDurationMs` | integer | Duration of the rebuilt deliverable audio. |

```json
{ "ok": true, "totalLines": 312, "keptDurationMs": 845000 }
```

## Behaviour

Guards against removing the only take, and against removing the last enabled take (checked against the post-deletion set), then `EpisodeStore::delete_take` removes the take's audio + record and drops it from the priority order. `rebuild_and_report` re-cuts the deliverable from the remaining enabled takes off the request thread (`spawn_blocking`). No event rows written.

## Related

- [`GET /v2/episodes/{id}/takes`](./get-episodes-id-takes.md) — list takes
- [`POST /v2/episodes/{id}/takes/select`](./post-episodes-id-takes-select.md) — reorder/enable then rebuild
- [`GET /v2/episodes/{id}/takes/{takeId}/audio`](./get-episodes-id-takes-takeid-audio.md) — preview a take before deleting
