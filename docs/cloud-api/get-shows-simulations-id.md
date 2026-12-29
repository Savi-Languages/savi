# `GET /v2/shows/simulations/{id}`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** Byte-identical to `GET /v2/media/simulations/{id}` — same handler (`crates/savi-cloud/src/shows/simulations.rs::get_simulation`). New callers should use [`GET /v2/media/simulations/{id}`](./get-media-simulations-id.md). Removal tracked separately (see the [alias table](./README.md#legacy-v2shows-aliases-sv-48)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/simulations.rs::get_simulation`

## Request / Response

Unchanged path shape. Full response body, incl. the SV-48 `mediaType`/`seasonNumber` fields: [`GET /v2/media/simulations/{id}`](./get-media-simulations-id.md).

## Related

- [`GET /v2/media/simulations/{id}`](./get-media-simulations-id.md) — the canonical route
- [`POST /v2/shows/simulate`](./post-shows-simulate.md), [`GET /v2/shows/simulations`](./get-shows-simulations.md)
- [`show_simulation_gains`](../database/show_simulation_gains.md)
