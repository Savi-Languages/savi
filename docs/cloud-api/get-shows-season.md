# `GET /v2/shows/{tmdbId}/season/{seasonNumber}`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** Byte-identical to `GET /v2/media/tv/{tmdbId}/season/{n}` — same handler (`crates/savi-cloud/src/shows/catalog.rs::get_show_season`), same request/response shape, just mounted at the pre-SV-48 path. New callers should use [`GET /v2/media/tv/{tmdbId}/season/{n}`](./get-media-tv-season.md). Removal tracked separately (see the [alias table](./README.md#legacy-v2shows-aliases-sv-48)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/catalog.rs::get_show_season`

## Request / Response

Includes the same additive alias, season catalog, and episode air-date fields as the canonical route. Full request, response body, status codes, and behaviour: [`GET /v2/media/tv/{tmdbId}/season/{n}`](./get-media-tv-season.md).

## Related

- [`GET /v2/media/tv/{tmdbId}/season/{n}`](./get-media-tv-season.md) — the canonical route
- [`GET /v2/shows/search`](./get-shows-search.md), [`POST /v2/shows/episode-subtitles`](./post-shows-episode-subtitles.md)
