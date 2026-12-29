# `GET /v2/episodes/{id}/takes/{takeId}/audio`

> Serve one take's media-time-true audio (Range-aware) so the dashboard can preview a take before choosing.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/takes.rs::get_take_audio`

## Request

Path params:

| Param | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | The deliverable library id (`<show>/<episode>`); must pass `valid_id` and have a take store. |
| `takeId` | string | Yes | Take whose audio to serve. Must pass `valid_take_id` (≤ 64 chars, `[A-Za-z0-9_-]`). |

Query params: `token` accepted here (the `<audio>` element can't set the `Authorization` header — hence `?token=` support). Body: None.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Full take audio (AAC/m4a) via `ServeFile`. |
| `206 Partial Content` | Range request satisfied (scrubbing on iOS Safari needs 206s). |
| `400 Bad Request` | Invalid take/episode id. |
| `401 Unauthorized` | Missing/wrong token. |
| `404 Not Found` | No take store for `id`, or `take '<takeId>' not found` (audio file absent). |
| `500 Internal Server Error` | Serve failure. |

Body is the raw audio stream (`<takeId>` take's `take.m4a`), not JSON.

## Behaviour

Resolves the take store, builds the take audio path (`takes/<takeId>/take.m4a`), and streams it with `tower_http::services::ServeFile`, which handles HTTP Range requests (206) for scrubbing. Read-only — no rebuild, no event rows. The take audio is the internal media-time-true accumulator (file offset == media time), distinct from the user-facing condensed deliverable served by `/v2/episodes/{id}/audio`.

## Related

- [`GET /v2/episodes/{id}/takes`](./get-episodes-id-takes.md) — list takes (the dashboard source)
- [`POST /v2/episodes/{id}/takes/select`](./post-episodes-id-takes-select.md) — choose between previewed takes
- [`DELETE /v2/episodes/{id}/takes/{takeId}`](./delete-episodes-id-takes-takeid.md) — remove a take
