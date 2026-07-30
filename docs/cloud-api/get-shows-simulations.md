# `GET /v2/shows/simulations`

> New here? See the [concepts primer](../README.md).

> The watchlist (SV-30): every persisted simulation for one language, newest first — summary rows without the distribution arrays (those load on row expand via [the detail read](./get-shows-simulations-id.md)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::get_simulations`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | **yes** | The watchlist is language-scoped (same show under `es` and `ja` is two rows). |

## Response

`200 OK`:

```json
{
  "simulations": [
    { "id": "6f0b…", "lang": "es", "tmdbId": 70523, "seasonNumber": 1,
      "title": "Dark", "posterUrl": "…", "rating": 8.4, "genres": ["Drama"],
      "episodeCount": 10, "totalRuntimeMinutes": 510.0,
      "knownRatio": 0.831, "gainPerHour": 6.2,
      "newPerHour": 9.1, "reinforcedPerHour": 3.4, "gainedCount": 53,
      "wordsPerMinute": 131.4, "speakingMs": 14810000, "tokenCount": 42310,
      "reviewsPerDay": 20.0, "viewMinutesPerDay": 60.0, "watchGlossed": true,
      "simDays": 9, "createdAtMs": 1785312000000 }
  ]
}
```

`watchGlossed` is deliberately on the summary: the list must label glossed vs unglossed rows directly, because it changes how `knownRatio` reads (see [post-shows-simulate.md](./post-shows-simulate.md)).

`newPerHour`/`reinforcedPerHour` (the v0.37.0 recall-delta headline pair — clients display and sort on their sum) are `null` on rows simulated before v0.37.0; the UI falls back to `gainPerHour` for those until a re-run. Field semantics on [post-shows-simulate.md](./post-shows-simulate.md).

Sorting and filtering (gain rate, known %, speed, genre, rating) are client-side — a personal watchlist is dozens of rows, not thousands.

## Related

- [`POST /v2/shows/simulate`](./post-shows-simulate.md), [`GET /v2/shows/simulations/{id}`](./get-shows-simulations-id.md), [`DELETE /v2/shows/simulations/{id}`](./delete-shows-simulations-id.md)
- [`show_simulations`](../database/show_simulations.md)
