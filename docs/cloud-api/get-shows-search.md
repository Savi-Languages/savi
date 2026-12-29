# `GET /v2/shows/search`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** TV-only TMDB search — the query param is `query` (not `q`), and there is no `type` param (always TV). Same lookup/shaping logic as [`GET /v2/media/search?type=tv`](./get-media-search.md), reached through its own thin handler because the request shape differs. New callers should use [`GET /v2/media/search`](./get-media-search.md). Removal tracked separately (see the [alias table](./README.md#legacy-v2shows-aliases-sv-48)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/catalog.rs::get_shows_search`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `query` | string | **yes** | Free text — show name or fragment. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below; `results` may be empty. |
| `400 Bad Request` | Blank query. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | No `TMDB_READ_TOKEN` on this deployment. |
| `502 Bad Gateway` | TMDB failed; retryable. |

```json
{
  "results": [
    { "tmdbId": 70523, "title": "Dark", "year": 2017,
      "posterUrl": "https://image.tmdb.org/t/p/w500/dark.jpg" }
  ]
}
```

## Behaviour

Identical to [`GET /v2/media/search?type=tv`](./get-media-search.md): capped at 10 results, CDN-joined poster URLs, no genres/rating (those come from [`GET /v2/shows/{tmdbId}/season/{n}`](./get-shows-season.md)).

## Related

- [`GET /v2/media/search`](./get-media-search.md) — the canonical route (also handles movies)
- [`GET /v2/shows/{tmdbId}/season/{n}`](./get-shows-season.md) — the next step of the add-simulation flow
