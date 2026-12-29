# `GET /v2/media/simulations/{id}`

> New here? See the [concepts primer](../README.md).

> One simulation's full detail (SV-30, widened to films SV-48): the summary fields plus the gained-lemma distribution — same shape [`POST /v2/media/simulate`](./post-media-simulate.md) answers. **This route and [`GET /v2/shows/simulations/{id}`](./get-shows-simulations-id.md) are the same handler** — see the [alias table](./README.md#legacy-v2shows-aliases-sv-48).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/simulations.rs::get_simulation`

## Request

| Path | Notes |
| --- | --- |
| `id` | From the [watchlist](./get-media-simulations.md) or a simulate response. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The detail body — see [post-media-simulate.md](./post-media-simulate.md)'s response, including `mediaType`/`seasonNumber`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id — or another user's (indistinguishable on purpose). |

## Related

- [`GET /v2/shows/simulations/{id}`](./get-shows-simulations-id.md) — the legacy alias
- [`POST /v2/media/simulate`](./post-media-simulate.md), [`GET /v2/media/simulations`](./get-media-simulations.md)
- [`show_simulation_gains`](../database/show_simulation_gains.md) — where `gainBands`/`gainSupersenses` come from
