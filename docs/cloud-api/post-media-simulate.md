# `POST /v2/media/simulate`

> New here? See the [concepts primer](../README.md).

> The staged pipeline's final compute call, widened to films (SV-48): run the FSRS learning simulation — combined watch+reviews AND a reviews-only counterfactual — over the posted per-episode (or per-film) payloads against the user's current deck; persist and answer the watchlist detail. The algorithm is specified in [`../show-simulation.md`](../learning/show-simulation.md). **This route and [`POST /v2/shows/simulate`](./post-shows-simulate.md) are the exact same handler, registered at two paths** — a body with no `mediaType` field defaults to `"tv"` (so every pre-SV-48 client, which never sends the field, keeps working untouched), but a body posted to EITHER path that explicitly sets `mediaType: "movie"` is simulated as a film; the path itself carries no special-casing. See the [alias table](./README.md#legacy-v2shows-aliases-sv-48).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/simulation.rs::post_simulate`

## Request

Body limit: **8 MiB** (a long season of lemma counts exceeds axum's default).

A series:

```json
{
  "lang": "es", "tmdbId": 70523, "mediaType": "tv", "seasonNumber": 1,
  "title": "Dark", "posterUrl": "https://image.tmdb.org/t/p/w500/dark.jpg",
  "rating": 8.4, "genres": ["Drama", "Sci-Fi & Fantasy"],
  "reviewsPerDay": 20, "viewMinutesPerDay": 60, "watchGlossed": true,
  "episodes": [
    { "episodeNumber": 1, "runtimeMinutes": 51.0, "tokenCount": 4231,
      "speakingMs": 1481000, "lemmaCounts": [ { "lemma": "decir", "count": 12 } ] }
  ]
}
```

A film — `seasonNumber` absent, `episodes` carries exactly one element with `episodeNumber: 1`:

```json
{
  "lang": "es", "tmdbId": 1417, "mediaType": "movie",
  "title": "Pan's Labyrinth", "posterUrl": "https://image.tmdb.org/t/p/w500/pan.jpg",
  "rating": 7.7, "genres": ["Drama", "Fantasy", "War"],
  "reviewsPerDay": 20, "viewMinutesPerDay": 60, "watchGlossed": true,
  "episodes": [
    { "episodeNumber": 1, "runtimeMinutes": 118.0, "tokenCount": 9000,
      "speakingMs": 4000000, "lemmaCounts": [ { "lemma": "castillo", "count": 5 } ] }
  ]
}
```

| Field | Notes |
| --- | --- |
| `mediaType` | `"tv"` or `"movie"` (SV-48). **Omit = `"tv"`** — every client that predates this field keeps simulating a series untouched. |
| `seasonNumber` | **Required when `mediaType` is `"tv"`; must be absent/`null` for `"movie"`.** Validated explicitly (see Behaviour) — the store column is nullable now, so nothing downstream catches a missing season on its own. |
| `episodes` | For `"movie"`, must hold **exactly one** element (`episodeNumber: 1` by convention, matching [`POST /v2/media/subtitles`](./post-media-subtitles.md)'s film payload). For `"tv"`, one element per simulated episode, as before. |
| `title`/`posterUrl`/`rating`/`genres` | Display metadata from [`GET /v2/media/tv/{tmdbId}/season/{n}`](./get-media-tv-season.md) or [`GET /v2/media/movie/{tmdbId}`](./get-media-movie.md), persisted unverified. |
| `reviewsPerDay` | Clamped [0, 500]. Prefill from the review overview's `throughputPerDay`. |
| `viewMinutesPerDay` | Must be positive — RUNTIME watched per day (show or film). |
| `watchGlossed` | Default **true**. Whether the simulated watching has inline glossing on: per occurrence, a word whose recall sits below the user's `review.glossThreshold` setting (default 0.8) gets a Glossed exposure (restudy — full anchor reset) instead of a Bare one. **Part of the simulation's identity** (see Behaviour): the glossed and unglossed runs of one title coexist on the watchlist so the user can compare them. It also changes how `knownRatio` reads — glossed watching is ~fully comprehensible so the ratio measures cognitive load; unglossed watching stands or falls on it. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below — persisted and returned. |
| `400 Bad Request` | Empty episodes, non-positive view rate or runtime, blank title, an unknown `mediaType`, a `"tv"` request with no `seasonNumber`, or a `"movie"` request with `episodes.length != 1` **or a `seasonNumber` present**. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | No analyzer for `lang`. |

```json
{
  "id": "6f0b…", "lang": "es", "tmdbId": 70523, "mediaType": "tv", "seasonNumber": 1,
  "title": "Dark", "posterUrl": "…", "rating": 8.4, "genres": ["Drama", "Sci-Fi & Fantasy"],
  "episodeCount": 10, "totalRuntimeMinutes": 510.0,
  "knownRatio": 0.831, "gainPerHour": 6.2, "gainedCount": 53, "seededCount": 210,
  "wordsPerMinute": 131.4, "speakingMs": 14810000, "tokenCount": 42310,
  "reviewsPerDay": 20.0, "viewMinutesPerDay": 60.0, "watchGlossed": true, "simDays": 9,
  "createdAtMs": 1785312000000,
  "distributionAvailable": true,
  "gainBands": [ { "band": 1, "label": "1–1000", "count": 12 } ],
  "gainOffList": 3,
  "gainSupersenses": [ { "domain": "noun.food", "label": "Food", "count": 4 } ]
}
```

For a film, `mediaType` is `"movie"` and `seasonNumber` is `null`; every other field is the same shape.

| Field | Notes |
| --- | --- |
| `mediaType`/`seasonNumber` | Echo the request (SV-48). `seasonNumber` is `null` for a film. |
| `knownRatio` | `[0,1]` token-weighted expected UN-glossed recall at watch time (red < 0.7 in the UI). The metric's definition is glossing-independent; the glossing switch changes the learning *dynamics* feeding it. |
| `gainPerHour` | Title-attributable gained lemmas per RUNTIME hour — combined minus the reviews-only counterfactual, stability ≥ 21 days, **counted after a 60-day reviews-only settle period** (new words can't reach 21d inside a viewing window; see [`../show-simulation.md`](../learning/show-simulation.md)). The headline metric. |
| `seededCount` | New words the title introduces into the review pipeline (no prior card); `gainedCount` is the subset predicted to mature within the horizon. |
| `wordsPerMinute` | Raw tokens ÷ merged speaking minutes (silences excluded). |
| `distributionAvailable` | False for languages without frequency data — `gainBands`/`gainOffList` empty/0, core metrics still stand. |

## Behaviour

- **`mediaType`/`seasonNumber` pairing is validated explicitly**, immediately after the title check: `"tv"` requires `seasonNumber`; `"movie"` requires `episodes.len() == 1` AND rejects a `seasonNumber` if one is present; anything else is a `400`. This exists because the store's `season_number` column is nullable for every row now (0020) — nothing downstream would otherwise reject a malformed `"tv"` request with no season, or a `"movie"` request smuggling a season number into its stored identity (which would fork the same film's watchlist row: `(user, lang, tmdbId, "movie", seasonNumber)` differs by `seasonNumber`, defeating the replace-on-rerun identity below).
- **savi-core needs no change for a film.** A movie is a one-element `episodes` slice; `simulate_show` computes everything per-minute, not per-episode, so a 118-minute film at 60 min/day is simply two simulated days.
- **Replace-on-rerun**: one row per (user, lang, tmdbId, **mediaType**, seasonNumber, **watchGlossed**) — see [`show_simulations`](../database/show_simulations.md). A re-run mints a new id and the old one 404s, but only for the SAME media type + glossing choice: a film and a series sharing a `tmdbId` never collide, and flipping `watchGlossed` creates a second, independent row rather than overwriting the first.
- The deck is folded from the user's real event streams; the review sets each simulated day are selected by the real urgency ranking; the seed is per-user-per-title (`Option<i32>` season folded into the hash, so a movie's `None` never collides with a real season number), so a same-day re-run over unchanged data is byte-identical.
- **No events are written.** The result tables are derived and deletable.
- Gains are tagged with a frequency band and, where a language-specific
  WordNet map exists, a supersense at simulation time.

## Related

- [`POST /v2/shows/simulate`](./post-shows-simulate.md) — the legacy alias (same handler; `mediaType` defaults to `"tv"` when omitted, but an explicit value is honored)
- [`GET /v2/media/simulations`](./get-media-simulations.md), [`GET /v2/media/simulations/{id}`](./get-media-simulations-id.md), [`DELETE /v2/media/simulations/{id}`](./delete-media-simulations-id.md)
- [`../show-simulation.md`](../learning/show-simulation.md) — the algorithm
