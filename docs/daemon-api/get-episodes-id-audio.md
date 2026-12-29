# `GET /v2/episodes/{id}/audio`

> Stream an episode's condensed `.m4a` audio, with HTTP Range support.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/library_assets.rs::get_audio`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | Library id (flat stem or `Show/Ep`); must pass `valid_id`. |
| `Range` | header | string | no | Standard HTTP byte range; `ServeFile` answers with `206 Partial Content`. |
| `token` | query | string | maybe | Accepted as the auth token because the `<audio>` element can't set headers. |

No body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Full file, no Range request. Body is the `audio/mp4` bytes. |
| `206 Partial Content` | A `Range` request was served (iOS Safari scrubbing needs 206s). |
| `400 Bad Request` | `id` fails `valid_id`. |
| `404 Not Found` | `<library>/<id>.m4a` does not exist. |
| `500 Internal Server Error` | `ServeFile` failed to serve the file. |

Body is raw audio bytes, not JSON. Content-Type / Content-Length / Accept-Ranges are set by `tower_http::services::ServeFile`.

## Behaviour

Validates `id`, resolves `AppState::audio_path` (`<library>/<id>.m4a`), 404s if absent, then hands the request to `ServeFile::oneshot` so Range/conditional headers work — with the Content-Type forced to **`audio/mp4`** (the registered type for AAC-in-MP4): the extension-guessed `audio/m4a` is nonstandard and WebKit/AVFoundation refuses to play it, and since this URL carries no file extension, the header is all the player has to go on. Read-only; no event-store access. This is local re-listen library audio — the user-initiated capture exemption to the "ambient raw audio never stored" rule (see CLAUDE.md hard constraint #1). The `?token=` path matters here specifically: `<audio src>` can't attach an `Authorization` header.

## Related

- [`GET /v2/episodes/{id}`](get-episodes-id.md) — the sidecar that maps this audio's timeline.
- [`GET /v2/episodes/{id}/recap/audio`](get-episodes-id-recap-audio.md) — the recap reel audio, served the same way.
- [`README.md`](README.md) — daemon endpoint index.
