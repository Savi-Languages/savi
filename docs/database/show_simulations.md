# Table: `show_simulations`

> New here? See the [concepts primer](../README.md).

> One persisted show-selector result per user + language + show + season + **glossing choice** (SV-30): the watchlist row. **Derived data** — the deterministic output of `savi-core::simulate` over the user's (real) event log — deletable and replaced on re-run.

- **Lives in:** cloud Postgres only (savi-cloud)
- **Defined in:** `crates/savi-cloud/migrations/0008_show_selector.sql` (+ `0009_simulation_seeded.sql` adds `seeded_count`; `0010_simulation_glossing_identity.sql` widens the unique key)
- **Status:** active
- **Append-only / mutable:** **mutable** (replace-on-rerun, user-deletable). Not an event stream — no events are ever written by a simulation; hard constraint #3 governs the log this is *computed from*, not this cache of the computation.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Server-assigned UUID; a re-run mints a new id. |
| `user_id` | TEXT | no | Owner. |
| `lang` | TEXT | no | Language simulated (`es`, `ja`). The same show under two languages is two rows. |
| `tmdb_id` | BIGINT | no | TMDB series id — the show's stable identity. |
| `season_number` | INT | no | |
| `title` | TEXT | no | Display title at simulation time (client-supplied TMDB metadata). |
| `poster_url` | TEXT | yes | Full CDN URL, persisted so the watchlist renders without re-querying TMDB. |
| `rating` | DOUBLE PRECISION | yes | TMDB `vote_average` ("IMDB rating or similar"). |
| `episode_count` | INT | no | Episodes actually simulated. |
| `total_runtime_minutes` | DOUBLE PRECISION | no | Σ episode runtimes — the gain-rate denominator. |
| `known_ratio` | DOUBLE PRECISION | no | `[0,1]` token-weighted expected recall while watching (red < 0.7 in the UI). |
| `gain_per_hour` | DOUBLE PRECISION | no | Gained lemmas per RUNTIME hour. Counted after the 60-day reviews-only settle period (`simulate::SETTLE_DAYS`). The headline on legacy rows; superseded by the recall-delta pair below. |
| `new_per_hour` | DOUBLE PRECISION | yes | Net expected-recall delta vs the counterfactual per runtime hour, from lemmas with no prior card (the re-watch fix, 0013). NULL = simulated before v0.37.0; clients fall back to `gain_per_hour` until a re-run. |
| `reinforced_per_hour` | DOUBLE PRECISION | yes | Same delta from lemmas already on the ladder — a re-watch's sub-threshold reinforcement plus the signed review-displacement term. Clients display and sort on `new + reinforced`. |
| `gained_count` | INT | no | `= COUNT(show_simulation_gains rows)`, denormalized for the list read. |
| `seeded_count` | INT | no (default `0`) | New words the show introduces (no prior card) — the pipeline-entry count beside the matured `gained_count`. Added by 0009. |
| `words_per_minute` | DOUBLE PRECISION | no | Raw tokens ÷ merged speaking minutes (silences excluded). |
| `speaking_ms` | BIGINT | no | Season total merged cue time. |
| `token_count` | BIGINT | no | Season total raw tokens. |
| `reviews_per_day` | DOUBLE PRECISION | no | Parameter the user ran with. |
| `view_minutes_per_day` | DOUBLE PRECISION | no | Parameter the user ran with. |
| `watch_glossed` | BOOLEAN | no (default `TRUE`) | Whether the simulated watching had inline glossing on. Served on the LIST row, not just detail — it changes how `known_ratio` reads (glossed ≈ fully comprehensible, the ratio measures cognitive load; unglossed stands or falls on it). |
| `sim_days` | INT | no | Simulated days (≈ runtime ÷ view rate). |
| `created_at_ms` | BIGINT | no | When this simulation ran — shown in the detail view. |

## Indexes

- `show_simulations_pkey (id)`
- `show_simulations_identity_key UNIQUE (user_id, lang, tmdb_id, season_number, watch_glossed)` — the replace-on-rerun identity. **Glossing is part of it** (0010): the two rates describe the user's schedule, which they can't freely vary, so a fresh estimate of those supersedes the old row; glossing is a free choice that changes how the learning happens, and comparing the two side by side is the point. 0008 shipped the narrower four-column key.
- `idx_show_simulations_user_lang (user_id, lang, created_at_ms DESC)` — the watchlist read.

## Semantics

- **Re-run replaces, per glossing variant.** `simulation_put` deletes any row matching the unique tuple (children cascade), then inserts — so re-running the glossed simulation of a season leaves its unglossed sibling untouched, and the watchlist shows at most two rows per season: the latest of each. Determinism (see [`show-simulation.md`](../show-simulation.md)) is what makes that sound: a changed result means changed word data or algorithms, never noise.
- **Show metadata is client-supplied** (from the TMDB season endpoint) and persisted unverified — display data for the owner's own watchlist, nothing else reads it.
- Children: [`show_simulation_genres`](./show_simulation_genres.md), [`show_simulation_gains`](./show_simulation_gains.md), both `ON DELETE CASCADE`.

## Related

- [`POST /v2/shows/simulate`](../cloud-api/post-shows-simulate.md) — the only writer
- [`GET /v2/shows/simulations`](../cloud-api/get-shows-simulations.md), [`GET /v2/shows/simulations/{id}`](../cloud-api/get-shows-simulations-id.md), [`DELETE /v2/shows/simulations/{id}`](../cloud-api/delete-shows-simulations-id.md)
- [`../show-simulation.md`](../show-simulation.md) — the algorithm
