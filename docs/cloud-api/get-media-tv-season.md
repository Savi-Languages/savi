# `GET /v2/media/tv/{tmdbId}/season/{seasonNumber}`

> New here? See the [concepts primer](../README.md).

> Show detail (genres by name, rating, poster, season count) plus one season's episode list with runtimes (SV-30). Everything the simulation setup screen and the simulate request need, in one round trip. **This route and [`GET /v2/shows/{tmdbId}/season/{n}`](./get-shows-season.md) are the same handler** — see the [alias table](./README.md#legacy-v2shows-aliases-sv-48). There is no film equivalent of "season" — a movie's detail is [`GET /v2/media/movie/{tmdbId}`](./get-media-movie.md) instead.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/catalog.rs::get_show_season`

## Request

| Path | Notes |
| --- | --- |
| `tmdbId` | TMDB series id from [`GET /v2/media/search?type=tv`](./get-media-search.md). |
| `seasonNumber` | 1-based; 0 denotes catalog specials. |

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
    "rating": 8.4, "genres": ["Drama", "Sci-Fi & Fantasy"], "seasonCount": 3,
    "aliases": ["Dark"],
    "seasons": [{"seasonNumber": 1, "name": "Season 1", "episodeCount": 10, "airDate": "2017-12-01"}]
  },
  "season": {
    "seasonNumber": 1,
    "episodes": [
      { "episodeNumber": 1, "name": "Secrets", "runtimeMinutes": 51.0, "airDate": "2017-12-01", "overview": "Catalog episode description" },
      { "episodeNumber": 2, "name": "Lies", "runtimeMinutes": null, "airDate": null, "overview": null }
    ]
  }
}
```

## Behaviour

- **`runtimeMinutes` is nullable** — TMDB frequently omits per-episode runtimes. The client substitutes an editable default; the numbers the user finally runs with travel in the simulate request, so the server never guesses.
- `rating` is TMDB's `vote_average` (the issue's "IMDB rating or similar"); `0` is reported as `null` (unrated, not rated-zero).
- `show.aliases` contains the original title and provider alternative titles. `show.seasons` contains provider season numbers, labels, episode counts, and nullable air dates. These additive fields support conservative CSV matching; missing metadata never supplies a guessed identity. Episode `airDate` and `overview` are nullable. `overview` is the provider description (blank descriptions become null), used as evidence during AI numbering review.
- Two TMDB calls (`/tv/{id}?append_to_response=alternative_titles` + `/tv/{id}/season/{n}`) inside one `spawn_blocking`.
- The client passes `show`'s fields through to [`POST /v2/media/simulate`](./post-media-simulate.md), which persists them as display metadata.

## Related

- [`GET /v2/shows/{tmdbId}/season/{n}`](./get-shows-season.md) — the legacy alias
- [`GET /v2/media/search`](./get-media-search.md), [`POST /v2/media/subtitles`](./post-media-subtitles.md)
