# Table: `show_simulation_genres`

> New here? See the [concepts primer](../README.md).

> Genres of a simulated show (SV-30), one row per genre — normalized out of [`show_simulations`](./show_simulations.md) so the watchlist can filter by genre without JSON-in-a-cell.

- **Lives in:** cloud Postgres only (savi-cloud)
- **Defined in:** `crates/savi-cloud/migrations/0008_show_selector.sql`
- **Status:** active
- **Append-only / mutable:** follows its parent — written with the simulation, gone with it (`ON DELETE CASCADE`).

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `simulation_id` | TEXT | no | `REFERENCES show_simulations(id) ON DELETE CASCADE`. |
| `genre` | TEXT | no | TMDB genre name (`"Drama"`, `"Sci-Fi & Fantasy"`), verbatim. |

PRIMARY KEY `(simulation_id, genre)`.

## Related

- [`show_simulations`](./show_simulations.md) — parent
