# `GET /v2/media/search`

> New here? See the [concepts primer](../README.md).

> TMDB search for the media-selector picker, over either media type (SV-48). The media-type-neutral successor to [`GET /v2/shows/search`](./get-shows-search.md), which stays as a TV-only alias for shipped desktop builds — see the [alias table](./README.md#legacy-v2shows-aliases-sv-48).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/catalog.rs::get_media_search`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `q` | string | **yes** | Free text — title or fragment. (Note: `q`, not `query` — the legacy alias keeps the old param name; see below.) |
| `type` | `"tv"` \| `"movie"` | **yes** | No default — unlike the legacy route, there is nothing worth guessing. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below; `results` may be empty. |
| `400 Bad Request` | Blank `q`; `type` is neither `"tv"` nor `"movie"`; or `q`/`type` is missing from the query string entirely (axum's own `Query` extractor rejection, not app-level validation — same status, plain-text body instead of JSON). |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | No `TMDB_READ_TOKEN` on this deployment. |
| `502 Bad Gateway` | TMDB failed; retryable. |

```json
{
  "results": [
    { "tmdbId": 1417, "title": "Pan's Labyrinth", "year": 2006,
      "posterUrl": "https://image.tmdb.org/t/p/w500/pan.jpg" }
  ]
}
```

Same shape for both media types — a movie hit carries no season count (that's [`GET /v2/media/movie/{tmdbId}`](./get-media-movie.md)'s job, mirroring how a TV hit's genres/rating live in [`GET /v2/media/tv/{tmdbId}/season/{n}`](./get-media-tv-season.md)).

## Behaviour

- Capped at **10** results — TMDB's first page is relevance-ranked and a picker wants a shortlist.
- `posterUrl` is pre-joined with the w500 CDN base, same as [`GET /v2/posters`](./get-posters.md); never bytes.
- `type: "movie"` calls TMDB's `/search/movie`; `type: "tv"` calls `/search/tv` — same as the legacy route. The TMDB token never leaves the cloud (hard constraint #4); lookup runs on `spawn_blocking` like every outbound call.
- Genres and rating are NOT here for either type — TMDB search returns only genre ids. They come from the per-title detail call: [`GET /v2/media/tv/{tmdbId}/season/{n}`](./get-media-tv-season.md) (TV) or [`GET /v2/media/movie/{tmdbId}`](./get-media-movie.md) (film).

## Related

- [`GET /v2/shows/search`](./get-shows-search.md) — the legacy TV-only alias (`query`, not `q`)
- [`GET /v2/media/tv/{tmdbId}/season/{n}`](./get-media-tv-season.md), [`GET /v2/media/movie/{tmdbId}`](./get-media-movie.md) — the next step of the add-simulation flow
