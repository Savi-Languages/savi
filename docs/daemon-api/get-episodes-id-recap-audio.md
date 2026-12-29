# `GET /v2/episodes/{id}/recap/audio`

> Stream the episode's recap reel `.recap.m4a`, with HTTP Range support.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/recap_routes.rs::get_recap_audio`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | Library id (flat stem or `Show/Ep`); must pass `valid_id`. |
| `Range` | header | string | no | Standard HTTP byte range; served as `206 Partial Content`. |
| `token` | query | string | maybe | Accepted as the auth token because `<audio>` can't set headers. |

No body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Full reel, no Range request. Body is `audio/mp4` bytes. |
| `206 Partial Content` | A `Range` request was served (iOS Safari scrubbing needs 206s). |
| `400 Bad Request` | `id` fails `valid_id`. |
| `404 Not Found` | `<library>/<id>.recap.m4a` does not exist (no reel built yet — call `POST .../recap` first). |
| `500 Internal Server Error` | `ServeFile` failed to serve the file. |

Body is raw audio bytes, not JSON.

## Behaviour

Same code path as `get_audio`: validates `id`, resolves `AppState::recap_audio_path` (`<library>/<id>.recap.m4a`), 404s if absent, and serves via `ServeFile::oneshot` for Range support. Read-only; no event-store access. The reel must be built first with `POST /v2/episodes/{id}/recap`; until then this 404s.

## Related

- [`POST /v2/episodes/{id}/recap`](post-episodes-id-recap.md) — builds the file this serves.
- [`GET /v2/episodes/{id}/audio`](get-episodes-id-audio.md) — the full episode audio, served identically.
- [`README.md`](README.md) — daemon endpoint index.
