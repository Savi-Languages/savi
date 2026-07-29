# `GET /v2/shows/search`

> New here? See the [concepts primer](../README.md).

> TMDB TV search for the show-selector's picker (SV-30). TV-only — a season selector has no meaning for films.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::get_shows_search`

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

- Capped at **10** results — TMDB's first page is relevance-ranked and a picker wants a shortlist.
- `posterUrl` is pre-joined with the w500 CDN base, same as [`GET /v2/posters`](./get-posters.md); never bytes.
- The TMDB token never leaves the cloud (hard constraint #4); lookup runs on `spawn_blocking` like every outbound call.
- Genres and rating are NOT here — TMDB search returns only genre ids. They come from [`GET /v2/shows/{tmdbId}/season/{n}`](./get-shows-season.md), whose detail call has the names.

## Related

- [`GET /v2/shows/{tmdbId}/season/{n}`](./get-shows-season.md) — the next step of the add-simulation flow
