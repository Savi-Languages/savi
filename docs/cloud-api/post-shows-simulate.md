# `POST /v2/shows/simulate`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** Byte-identical to `POST /v2/media/simulate` with `mediaType: "tv"` implied: same handler (`crates/savi-cloud/src/shows.rs::post_simulate`), same body limit, same behaviour. New callers should use [`POST /v2/media/simulate`](./post-media-simulate.md) — it also handles films. Removal tracked separately, once every shipped build is ≥ 0.53 (see the [alias table](./README.md#legacy-v2shows-aliases-sv-48)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::post_simulate`

## Request / Response

Unchanged from before SV-48 — a body with no `mediaType` field is simulated as `"tv"`, and `seasonNumber` is still required. Full request/response shape, status codes, and behaviour: [`POST /v2/media/simulate`](./post-media-simulate.md).

## Related

- [`POST /v2/media/simulate`](./post-media-simulate.md) — the canonical route (also handles films)
- [`GET /v2/shows/simulations`](./get-shows-simulations.md), [`GET /v2/shows/simulations/{id}`](./get-shows-simulations-id.md), [`DELETE /v2/shows/simulations/{id}`](./delete-shows-simulations-id.md)
- [`../show-simulation.md`](../show-simulation.md) — the algorithm
