# `POST /v2/shows/simulate`

> New here? See the [concepts primer](../README.md).

> The staged pipeline's final compute call (SV-30): run the FSRS learning simulation — combined watch+reviews AND a reviews-only counterfactual — over the posted per-episode payloads against the user's current deck; persist and answer the watchlist detail. The algorithm is specified in [`../show-simulation.md`](../show-simulation.md).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::post_simulate`

## Request

Body limit: **8 MiB** (a long season of lemma counts exceeds axum's default).

```json
{
  "lang": "es", "tmdbId": 70523, "seasonNumber": 1,
  "title": "Dark", "posterUrl": "https://image.tmdb.org/t/p/w500/dark.jpg",
  "rating": 8.4, "genres": ["Drama", "Sci-Fi & Fantasy"],
  "reviewsPerDay": 20, "viewMinutesPerDay": 60, "watchGlossed": true,
  "episodes": [
    { "episodeNumber": 1, "runtimeMinutes": 51.0, "tokenCount": 4231,
      "speakingMs": 1481000, "lemmaCounts": [ { "lemma": "decir", "count": 12 } ] }
  ]
}
```

| Field | Notes |
| --- | --- |
| `title`/`posterUrl`/`rating`/`genres` | Display metadata from [`GET /v2/shows/{tmdbId}/season/{n}`](./get-shows-season.md), persisted unverified. |
| `reviewsPerDay` | Clamped [0, 500]. Prefill from the review overview's `throughputPerDay`. |
| `viewMinutesPerDay` | Must be positive — show RUNTIME watched per day. |
| `watchGlossed` | Default **true**. Whether the simulated watching has inline glossing on: per occurrence, a word whose recall sits below the user's `review.glossThreshold` setting (default 0.8) gets a Glossed exposure (restudy — full anchor reset) instead of a Bare one. **Part of the simulation's identity** (see Behaviour): the glossed and unglossed runs of one season coexist on the watchlist so the user can compare them. It also changes how `knownRatio` reads — glossed shows are ~fully comprehensible so the ratio measures cognitive load; unglossed shows stand or fall on it. |
| `episodes[]` | The payloads from [episode-subtitles](./post-shows-episode-subtitles.md)/[parse-subtitles](./post-shows-parse-subtitles.md), each merged with its FINAL `runtimeMinutes` (TMDB value or the user's edit). |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below — persisted and returned. |
| `400 Bad Request` | Empty episodes, non-positive view rate or runtime, blank title. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | No analyzer for `lang`. |

```json
{
  "id": "6f0b…", "lang": "es", "tmdbId": 70523, "seasonNumber": 1,
  "title": "Dark", "posterUrl": "…", "rating": 8.4, "genres": ["Drama", "Sci-Fi & Fantasy"],
  "episodeCount": 10, "totalRuntimeMinutes": 510.0,
  "knownRatio": 0.831, "gainPerHour": 6.2, "newPerHour": 9.1, "reinforcedPerHour": 3.4,
  "gainedCount": 53, "seededCount": 210,
  "wordsPerMinute": 131.4, "speakingMs": 14810000, "tokenCount": 42310,
  "reviewsPerDay": 20.0, "viewMinutesPerDay": 60.0, "watchGlossed": true, "simDays": 9,
  "createdAtMs": 1785312000000,
  "distributionAvailable": true,
  "gainBands": [ { "band": 1, "label": "1–1000", "count": 12 } ],
  "gainOffList": 3,
  "gainSupersenses": [ { "domain": "noun.food", "label": "Food", "count": 4 } ]
}
```

| Field | Notes |
| --- | --- |
| `knownRatio` | `[0,1]` token-weighted expected UN-glossed recall at watch time (red < 0.7 in the UI). The metric's definition is glossing-independent; the glossing switch changes the learning *dynamics* feeding it. |
| `gainPerHour` | Show-attributable gained lemmas per RUNTIME hour — combined minus the reviews-only counterfactual, stability ≥ 21 days, **counted after a 60-day reviews-only settle period** (new words can't reach 21d inside a viewing window; see [`../show-simulation.md`](../show-simulation.md)). The headline on legacy rows; superseded by the recall-delta pair below. |
| `newPerHour`, `reinforcedPerHour` | The headline pair since v0.37.0 (re-watch fix): net expected-recall delta vs the counterfactual at the horizon, per runtime hour, over the WHOLE deck — `new` from lemmas with no prior card, `reinforced` from ladder lemmas (a re-watch's sub-threshold refreshes + the signed review-displacement term). Clients display `new + reinforced` as the headline and sort on it. `null` on rows simulated before v0.37.0 — re-run to populate. See [`../show-simulation.md`](../show-simulation.md). |
| `seededCount` | New words the show introduces into the review pipeline (no prior card); `gainedCount` is the subset predicted to mature within the horizon. |
| `wordsPerMinute` | Raw tokens ÷ merged speaking minutes (silences excluded). |
| `distributionAvailable` | False for languages without frequency data (Japanese) — `gainBands`/`gainOffList` empty/0, core metrics still stand. |

## Behaviour

- **Replace-on-rerun**: one row per (user, lang, tmdbId, seasonNumber, **watchGlossed**) — see [`show_simulations`](../database/show_simulations.md). A re-run mints a new id and the old one 404s, but only for the SAME glossing choice: flipping `watchGlossed` creates a second, independent row rather than overwriting the first. The rates are schedule facts the user can't freely vary, so a new estimate supersedes; glossing is a free choice worth comparing.
- The deck is folded from the user's real event streams; the review sets each simulated day are selected by the real urgency ranking; the seed is per-user-per-show, so a same-day re-run over unchanged data is byte-identical.
- **No events are written.** The result tables are derived and deletable.
- Gains are tagged with frequency band + WordNet supersense at simulation time (Spanish only).

## Related

- [`GET /v2/shows/simulations`](./get-shows-simulations.md), [`GET /v2/shows/simulations/{id}`](./get-shows-simulations-id.md), [`DELETE /v2/shows/simulations/{id}`](./delete-shows-simulations-id.md)
- [`../show-simulation.md`](../show-simulation.md) — the algorithm
