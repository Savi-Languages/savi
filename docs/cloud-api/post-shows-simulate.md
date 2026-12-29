# `POST /v2/shows/simulate`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** This path is registered to the **exact same handler** as `POST /v2/media/simulate` (`crates/savi-cloud/src/shows/simulation.rs::post_simulate`) — not a wrapper, not a forced `mediaType`. A body with no `mediaType` field defaults to `"tv"` (so every pre-SV-48 client, which never sends the field, keeps working byte-identically), but nothing stops a caller from posting `mediaType: "movie"` to THIS path — it simulates a film exactly as `/v2/media/simulate` would. No shipped client does this today; new callers should use [`POST /v2/media/simulate`](./post-media-simulate.md) for clarity, since that's the route this behaviour is documented under. Removal tracked separately, once every shipped build is ≥ 0.53 (see the [alias table](./README.md#legacy-v2shows-aliases-sv-48)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/simulation.rs::post_simulate`

## Request / Response

Same handler as `/v2/media/simulate`, so the same request/response shape, status codes, and behaviour apply — including the `mediaType`/`seasonNumber` validation pairing: [`POST /v2/media/simulate`](./post-media-simulate.md).

## Related

- [`POST /v2/media/simulate`](./post-media-simulate.md) — the canonical route (also handles films)
- [`GET /v2/shows/simulations`](./get-shows-simulations.md), [`GET /v2/shows/simulations/{id}`](./get-shows-simulations-id.md), [`DELETE /v2/shows/simulations/{id}`](./delete-shows-simulations-id.md)
- [`../show-simulation.md`](../learning/show-simulation.md) — the algorithm
