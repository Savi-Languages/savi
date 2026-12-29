# `POST /v2/shows/episode-subtitles`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** Fetch + process ONE episode's subtitles from OpenSubtitles, TV-only. Byte-identical body/response shape to before SV-48: no `mediaType` field, `seasonNumber`+`episodeNumber` always required. Internally builds the same `SubtitleQuery::Episode` that [`POST /v2/media/subtitles`](./post-media-subtitles.md) (`mediaType: "tv"`) builds, and shares its fetch/process pipeline — see the [alias table](./README.md#legacy-v2shows-aliases-sv-48). New callers, and anything that needs to fetch a **film's** subtitles, should use `POST /v2/media/subtitles`. Removal tracked separately.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/subtitles.rs::post_episode_subtitles`

## Request

```json
{ "lang": "es", "tmdbId": 70523, "seasonNumber": 1, "episodeNumber": 3 }
```

## Response

Same status vocabulary, response body shape, closed-caption scrubbing, upload-cache-first behaviour, and key-rotation semantics as [`POST /v2/media/subtitles`](./post-media-subtitles.md)'s TV arm — see that page for the full reference (400 for a malformed body doesn't apply here: every field is always required, matching the pre-SV-48 contract).

## Related

- [`POST /v2/media/subtitles`](./post-media-subtitles.md) — the canonical route (also handles films)
- [`POST /v2/shows/parse-subtitles`](./post-shows-parse-subtitles.md) — the upload fallback with the same response shape
- [`api_keys`](../database/api_keys.md), [`GET /v2/api-keys`](./get-api-keys.md)
- [`../show-simulation.md`](../learning/show-simulation.md) — what the payload feeds
