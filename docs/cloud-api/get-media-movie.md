# `GET /v2/media/movie/{tmdbId}`

> New here? See the [concepts primer](../README.md).

> A film's full detail (SV-48): the movie counterpart to [`GET /v2/media/tv/{tmdbId}/season/{n}`](./get-media-tv-season.md). No legacy `/v2/shows/*` equivalent exists — movies are new in SV-48.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/catalog.rs::get_media_movie`

## Request

| Path | Notes |
| --- | --- |
| `tmdbId` | TMDB movie id from [`GET /v2/media/search?type=movie`](./get-media-search.md). |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | TMDB knows no such film. |
| `501 Not Implemented` | No `TMDB_READ_TOKEN` on this deployment. |
| `502 Bad Gateway` | TMDB failed; retryable. |

```json
{
  "tmdbId": 1417, "title": "Pan's Labyrinth", "year": 2006,
  "posterUrl": "https://image.tmdb.org/t/p/w500/pan.jpg",
  "rating": 7.7, "genres": ["Drama", "Fantasy", "War"],
  "runtimeMinutes": 118.0
}
```

## Behaviour

- **`runtimeMinutes` is nullable** — TMDB frequently omits it for less-cataloged films, same posture as an episode's runtime. The client substitutes an editable default; the number the user finally runs with travels in the simulate request.
- `rating` is TMDB's `vote_average`; `0` is reported as `null` (unrated, not rated-zero) — same convention as the TV rating.
- **One TMDB call**, unlike the TV season route's two: `/search/movie` carries neither runtime nor genre names, so `/movie/{id}` is the only place this detail lives (mirrors why `show_detail` is a separate call from `search_tv`).
- The client passes these fields through to [`POST /v2/media/simulate`](./post-media-simulate.md) (`mediaType: "movie"`), which persists them as display metadata — same as a TV show's fields.

## Related

- [`GET /v2/media/search`](./get-media-search.md) — `type=movie` finds the id
- [`POST /v2/media/subtitles`](./post-media-subtitles.md), [`POST /v2/media/simulate`](./post-media-simulate.md)
