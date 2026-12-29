# `GET /v2/media/simulations`

> New here? See the [concepts primer](../README.md).

> The watchlist (SV-30, widened to films SV-48): every persisted simulation for one language, newest first — summary rows without the distribution arrays (those load on row expand via [the detail read](./get-media-simulations-id.md)). **This route and [`GET /v2/shows/simulations`](./get-shows-simulations.md) are the same handler** — see the [alias table](./README.md#legacy-v2shows-aliases-sv-48).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/simulations.rs::get_simulations`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | **yes** | The watchlist is language-scoped (same title under `es` and `ja` is two rows). |

## Response

`200 OK`:

```json
{
  "simulations": [
    { "id": "6f0b…", "lang": "es", "tmdbId": 70523, "mediaType": "tv", "seasonNumber": 1,
      "title": "Dark", "posterUrl": "…", "rating": 8.4, "genres": ["Drama"],
      "episodeCount": 10, "totalRuntimeMinutes": 510.0,
      "knownRatio": 0.831, "gainPerHour": 6.2, "gainedCount": 53,
      "wordsPerMinute": 131.4, "speakingMs": 14810000, "tokenCount": 42310,
      "reviewsPerDay": 20.0, "viewMinutesPerDay": 60.0, "watchGlossed": true,
      "simDays": 9, "createdAtMs": 1785312000000 },
    { "id": "a1c2…", "lang": "es", "tmdbId": 1417, "mediaType": "movie", "seasonNumber": null,
      "title": "Pan's Labyrinth", "posterUrl": "…", "rating": 7.7, "genres": ["Drama", "Fantasy"],
      "episodeCount": 1, "totalRuntimeMinutes": 118.0,
      "knownRatio": 0.72, "gainPerHour": 4.1, "gainedCount": 8,
      "wordsPerMinute": 135.0, "speakingMs": 3800000, "tokenCount": 8550,
      "reviewsPerDay": 20.0, "viewMinutesPerDay": 60.0, "watchGlossed": true,
      "simDays": 2, "createdAtMs": 1785312500000 }
  ]
}
```

`mediaType` (`"tv"`/`"movie"`, SV-48) and `seasonNumber` (`null` for a film) are on every row, alongside `watchGlossed` — the list must label a row's media type and glossing choice without a detail fetch, because they change how `knownRatio` reads (see [post-media-simulate.md](./post-media-simulate.md)).

Sorting and filtering (gain rate, known %, speed, genre, rating, media type) are client-side — a personal watchlist is dozens of rows, not thousands.

## Related

- [`GET /v2/shows/simulations`](./get-shows-simulations.md) — the legacy alias
- [`POST /v2/media/simulate`](./post-media-simulate.md), [`GET /v2/media/simulations/{id}`](./get-media-simulations-id.md), [`DELETE /v2/media/simulations/{id}`](./delete-media-simulations-id.md)
- [`show_simulations`](../database/show_simulations.md)
