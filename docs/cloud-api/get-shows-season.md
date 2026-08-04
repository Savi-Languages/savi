# `GET /v2/shows/{tmdbId}/season/{seasonNumber}`

> New here? See the [concepts primer](../README.md).

> Show detail (genres by name, rating, poster, season count) plus one season's episode list with runtimes (SV-30). Everything the simulation setup screen and the simulate request need, in one round trip.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::get_show_season`

## Request

| Path | Notes |
| --- | --- |
| `tmdbId` | TMDB series id from [`GET /v2/shows/search`](./get-shows-search.md). |
| `seasonNumber` | 1-based. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | TMDB knows no such show or season. |
| `501 Not Implemented` | No `TMDB_READ_TOKEN` on this deployment. |
| `502 Bad Gateway` | TMDB failed; retryable. |

```json
{
  "show": {
    "tmdbId": 70523, "title": "Dark", "year": 2017,
    "posterUrl": "https://image.tmdb.org/t/p/w500/dark.jpg",
    "rating": 8.4, "genres": ["Drama", "Sci-Fi & Fantasy"], "seasonCount": 3
  },
  "season": {
    "seasonNumber": 1,
    "episodes": [
      { "episodeNumber": 1, "name": "Secrets", "runtimeMinutes": 51.0 },
      { "episodeNumber": 2, "name": "Lies", "runtimeMinutes": null }
    ]
  }
}
```

## Behaviour

- **`runtimeMinutes` is nullable** — TMDB frequently omits per-episode runtimes. The client substitutes an editable default; the numbers the user finally runs with travel in the simulate request, so the server never guesses.
- `rating` is TMDB's `vote_average` (the issue's "IMDB rating or similar"); `0` is reported as `null` (unrated, not rated-zero).
- Two TMDB calls (`/tv/{id}` + `/tv/{id}/season/{n}`) inside one `spawn_blocking`.
- The client passes `show`'s fields through to [`POST /v2/shows/simulate`](./post-shows-simulate.md), which persists them as display metadata.

## Related

- [`GET /v2/shows/search`](./get-shows-search.md), [`POST /v2/shows/episode-subtitles`](./post-shows-episode-subtitles.md)
