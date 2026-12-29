# `GET /v2/episodes/{id}/subtitles`

> New here? See the [concepts primer](../README.md).

> The raw subtitle track exactly as captured (`.episodes/<captureId>/subtitles.<fmt>` — SRT/VTT/ASS). The upload loop ships this to the user's Drive alongside the audio; the sidecar is derived from it, but the raw track is the fidelity source.

- **Surface:** daemon (savi-daemon)
- **Auth:** LAN token or owner JWT (standard daemon auth)
- **Handler:** `crates/savi-daemon/src/http/library_assets.rs::get_subtitles`

## Request

Path params: `id` — the library-relative episode id, percent-encoded.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The raw track bytes, `Content-Type: text/plain; charset=utf-8`. The format is in the [sync-manifest](./get-episodes-id-sync-manifest.md)'s `subtitlesFormat`. |
| `400 Bad Request` | Invalid id. |
| `404 Not Found` | Episode has no take store (legacy flat ingest) or no subtitle file. |

## Related

- [`GET /v2/episodes/{id}/sync-manifest`](./get-episodes-id-sync-manifest.md) — carries `subtitlesFormat` + this file's md5
- [`POST /v2/episode/transcript`](./post-episode-transcript.md) — how sideloaded tracks get here
