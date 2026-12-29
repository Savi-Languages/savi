# `GET /v2/shows/simulations`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** Byte-identical to `GET /v2/media/simulations` — same handler (`crates/savi-cloud/src/shows/simulations.rs::get_simulations`), rows now also carry `mediaType`/`seasonNumber` for both. New callers should use [`GET /v2/media/simulations`](./get-media-simulations.md). Removal tracked separately (see the [alias table](./README.md#legacy-v2shows-aliases-sv-48)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/simulations.rs::get_simulations`

## Request / Response

Unchanged path/query shape. Full response body, incl. the SV-48 `mediaType`/`seasonNumber` fields: [`GET /v2/media/simulations`](./get-media-simulations.md).

## Related

- [`GET /v2/media/simulations`](./get-media-simulations.md) — the canonical route
- [`POST /v2/shows/simulate`](./post-shows-simulate.md), [`GET /v2/shows/simulations/{id}`](./get-shows-simulations-id.md), [`DELETE /v2/shows/simulations/{id}`](./delete-shows-simulations-id.md)
- [`show_simulations`](../database/show_simulations.md)
