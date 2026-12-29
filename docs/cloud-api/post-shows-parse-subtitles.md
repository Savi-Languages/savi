# `POST /v2/shows/parse-subtitles`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** Byte-identical to `POST /v2/media/parse-subtitles` — same handler (`crates/savi-cloud/src/shows/subtitles.rs::post_parse_subtitles`), same request/response shape (this route's shape never changed — films just don't have an upload-cache identity yet). New callers should use [`POST /v2/media/parse-subtitles`](./post-media-parse-subtitles.md). Removal tracked separately (see the [alias table](./README.md#legacy-v2shows-aliases-sv-48)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/subtitles.rs::post_parse_subtitles`

## Request / Response

Unchanged shape. Full request/response body, status codes, and behaviour: [`POST /v2/media/parse-subtitles`](./post-media-parse-subtitles.md).

## Related

- [`POST /v2/media/parse-subtitles`](./post-media-parse-subtitles.md) — the canonical route
- [`POST /v2/shows/episode-subtitles`](./post-shows-episode-subtitles.md), [`POST /v2/shows/simulate`](./post-shows-simulate.md)
