# Table: `show_simulation_gains`

> New here? See the [concepts primer](../README.md).

> One row per **gained lemma** of a simulation (SV-30): a corpus word the show — and not reviews alone — is predicted to push over the 21-day maturity line. Powers the detail view's distribution panel and stays re-aggregable.

- **Lives in:** cloud Postgres only (savi-cloud)
- **Defined in:** `crates/savi-cloud/migrations/0008_show_selector.sql`
- **Status:** active
- **Append-only / mutable:** follows its parent — written with the simulation, gone with it (`ON DELETE CASCADE`).

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `simulation_id` | TEXT | no | `REFERENCES show_simulations(id) ON DELETE CASCADE`. |
| `lemma` | TEXT | no | Analyzer lemma. |
| `end_stability_days` | DOUBLE PRECISION | no | Governing (lowest presentable) comprehension-sense stability at the end of the combined run — how firmly the word lands. |
| `band` | INT | yes | 1-based frequency band (1000-lemma bands, `frequency::bands_for`). NULL = off-list, **or** a language with no frequency data (Japanese). |
| `supersense` | TEXT | yes | WordNet lexicographer domain (`noun.food`). NULL = unmapped or no supersense data for the language. |

PRIMARY KEY `(simulation_id, lemma)`.

## Semantics

- Band and supersense are stamped **at simulation time** with the then-current data — consistent with the stored metrics, which are also a snapshot. A re-run re-tags.
- The gain predicate and the counterfactual subtraction are specified in [`../show-simulation.md`](../show-simulation.md).

## Related

- [`show_simulations`](./show_simulations.md) — parent
- [`GET /v2/shows/simulations/{id}`](../cloud-api/get-shows-simulations-id.md) — serves these as `gainBands` / `gainSupersenses`
