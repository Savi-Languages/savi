# `POST /v2/episodes/{id}/takes/select`

> Apply a take selection (reorder priority and/or enable-disable), then rebuild the condensed deliverable.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/lib.rs::post_select_takes`

## Request

Path params:

| Param | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | The deliverable library id (`<show>/<episode>`); must pass `valid_id` and have a take store. |

Query params: None.

JSON body (`SelectTakesBody` — both fields optional):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `order` | array of string \| null | No | New priority order — must be a permutation of the existing take ids (no adds/drops, else `400`). Index 0 wins overlaps. |
| `enabled` | object (string → bool) \| null | No | Per-take enable flags to apply, keyed by take id. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ ok, totalLines, keptDurationMs }` from the rebuild. |
| `400 Bad Request` | Invalid episode id; `order` not a permutation; or the selection would leave no enabled take (`{ "error": "at least one take must stay enabled" }`). |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | No take store for `id`, or an unknown take id in `enabled`. |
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

Applies `set_order` and/or `set_enabled` to the `EpisodeStore`, guards that at least one take stays enabled, then `rebuild_and_report` runs `episode_store::rebuild_deliverable` off the request thread (`spawn_blocking`). Rebuild stitches the enabled takes by priority (first take wins overlaps), condenses to `<library>/<show>/<episode>.m4a` + `.sidecar.json`, and patches sidecar title/lang from the store metadata. No event rows written.

Rebuilding subtracts measured silence from each enabled take **before** resolving
priority overlaps. An earlier silent take therefore leaves room for audible
replacement audio from a rewatch. This also handles recordings made before this
fix, without rewriting their take metadata.

## Related

- [`GET /v2/episodes/{id}/takes`](./get-episodes-id-takes.md) — list takes
- [`DELETE /v2/episodes/{id}/takes/{takeId}`](./delete-episodes-id-takes-takeid.md) — delete then rebuild
- [`POST /v2/capture/finish`](./post-capture-finish.md) — how takes accumulate

## Local diagnostics

This operation records local save/rebuild/cleanup diagnostics; see [capture diagnostics](../capture-diagnostics.md). Request and response contracts are unchanged.
