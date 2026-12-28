# Table: `show_simulations`

> New here? See the [concepts primer](../README.md).

> One persisted show-selector result per user + language + show + **media type** + season + **glossing choice** (SV-30, widened by SV-48): the watchlist row. **Derived data** — the deterministic output of `savi-core::simulate` over the user's (real) event log — deletable and replaced on re-run.

- **Lives in:** cloud Postgres only (savi-cloud)
- **Defined in:** `crates/savi-cloud/migrations/0008_show_selector.sql` (+ `0009_simulation_seeded.sql` adds `seeded_count`; `0010_simulation_glossing_identity.sql` widens the unique key; `0020_media_simulations.sql` adds `media_type`, makes `season_number` nullable for films, and moves the identity to an index)
- **Status:** active
- **Append-only / mutable:** **mutable** (replace-on-rerun, user-deletable). Not an event stream — no events are ever written by a simulation; hard constraint #3 governs the log this is *computed from*, not this cache of the computation.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Server-assigned UUID; a re-run mints a new id. |
| `user_id` | TEXT | no | Owner. |
| `lang` | TEXT | no | Language simulated (`es`, `ja`). The same show under two languages is two rows. |
| `tmdb_id` | BIGINT | no | TMDB series id — the show's stable identity. |
| `media_type` | TEXT | no (default `'tv'`) | `"tv"` or `"movie"` (0020, SV-48). Part of the identity: a film and a series can share a `tmdb_id` without colliding. Every row written before 0020 backfills as `'tv'`. |
| `season_number` | INT | **yes** (0020) | `NULL` for a film, which has no season. Every pre-0020 row keeps its real season number — the column only became nullable, existing rows were untouched. |
| `title` | TEXT | no | Display title at simulation time (client-supplied TMDB metadata). |
| `poster_url` | TEXT | yes | Full CDN URL, persisted so the watchlist renders without re-querying TMDB. |
| `rating` | DOUBLE PRECISION | yes | TMDB `vote_average` ("IMDB rating or similar"). |
| `episode_count` | INT | no | Episodes actually simulated. |
| `total_runtime_minutes` | DOUBLE PRECISION | no | Σ episode runtimes — the gain-rate denominator. |
| `known_ratio` | DOUBLE PRECISION | no | `[0,1]` token-weighted expected recall while watching (red < 0.7 in the UI). |
| `gain_per_hour` | DOUBLE PRECISION | no | Gained lemmas per RUNTIME hour — the headline metric. Counted after the 60-day reviews-only settle period (`simulate::SETTLE_DAYS`). |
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
- `show_simulations_identity_idx UNIQUE INDEX (user_id, lang, tmdb_id, media_type, COALESCE(season_number, -1), watch_glossed)` — the replace-on-rerun identity (0020, SV-48). An **index**, not a constraint: a plain `UNIQUE` constraint treats every `NULL` as distinct from every other `NULL`, so two runs of the same film (`season_number` both `NULL`) would both insert instead of the second replacing the first. `COALESCE(season_number, -1)` maps every film's `NULL` onto the same sentinel so they collide the way two runs of one season do; `-1` is safe because TMDB season numbers are never negative. Replaces `show_simulations_identity_key` (0010's `UNIQUE (user_id, lang, tmdb_id, season_number, watch_glossed)`, which 0020 drops).
- `idx_show_simulations_user_lang (user_id, lang, created_at_ms DESC)` — the watchlist read.

## Semantics

- **Re-run replaces, per glossing variant, per media type.** `simulation_put` deletes any row matching the identity tuple (children cascade), then inserts — so re-running the glossed simulation of a season leaves its unglossed sibling untouched, a film and a series sharing a `tmdb_id` never disturb each other, and the watchlist shows at most two rows per (show × season × media type): the latest of each glossing variant. Determinism (see [`show-simulation.md`](../learning/show-simulation.md)) is what makes that sound: a changed result means changed word data or algorithms, never noise.
- **The in-memory store mirrors the SQL exactly**: its replacement key compares `season_number.unwrap_or(-1)`, the same sentinel the Postgres index's `COALESCE` uses, so both backends agree on which rows collide.
- **Show metadata is client-supplied** (from the TMDB season endpoint) and persisted unverified — display data for the owner's own watchlist, nothing else reads it.
- Children: [`show_simulation_genres`](./show_simulation_genres.md), [`show_simulation_gains`](./show_simulation_gains.md), both `ON DELETE CASCADE`.
- **History:** v0.37.0 briefly added `new_per_hour`/`reinforced_per_hour` (an expected-recall headline split); rolled back in v0.37.2 after analysis showed the counterfactual-net matured count already prices re-watches fairly and the displacement it exposed was ~2%. Migration `0013_drop_simulation_recall_deltas.sql` drops the columns and replaces the original 0013 that added them.

## Related

- [`POST /v2/media/simulate`](../cloud-api/post-media-simulate.md) — the only writer (`/v2/shows/simulate` is the same handler, kept as a legacy alias — see [the alias table](../cloud-api/README.md#legacy-v2shows-aliases-sv-48))
- [`GET /v2/media/simulations`](../cloud-api/get-media-simulations.md), [`GET /v2/media/simulations/{id}`](../cloud-api/get-media-simulations-id.md), [`DELETE /v2/media/simulations/{id}`](../cloud-api/delete-media-simulations-id.md)
- [`../show-simulation.md`](../learning/show-simulation.md) — the algorithm
