# `GET /v2/shows/simulations/{id}`

> New here? See the [concepts primer](../README.md).

> One simulation's full detail (SV-30): the summary fields plus the gained-lemma distribution — same shape [`POST /v2/shows/simulate`](./post-shows-simulate.md) answers.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::get_simulation`

## Request

| Path | Notes |
| --- | --- |
| `id` | From the [watchlist](./get-shows-simulations.md) or a simulate response. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The detail body — see [post-shows-simulate.md](./post-shows-simulate.md)'s response. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id — or another user's (indistinguishable on purpose). |

## Related

- [`POST /v2/shows/simulate`](./post-shows-simulate.md), [`GET /v2/shows/simulations`](./get-shows-simulations.md)
- [`show_simulation_gains`](../database/show_simulation_gains.md) — where `gainBands`/`gainSupersenses` come from
