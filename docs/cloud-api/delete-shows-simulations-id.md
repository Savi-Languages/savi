# `DELETE /v2/shows/simulations/{id}`

> New here? See the [concepts primer](../README.md).

> **Legacy alias (SV-30, kept for shipped desktop builds — SV-48).** Byte-identical to `DELETE /v2/media/simulations/{id}` — same handler (`crates/savi-cloud/src/shows/simulations.rs::delete_simulation`). New callers should use [`DELETE /v2/media/simulations/{id}`](./delete-media-simulations-id.md). Removal tracked separately (see the [alias table](./README.md#legacy-v2shows-aliases-sv-48)).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows/simulations.rs::delete_simulation`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true }` |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id — or another user's (indistinguishable on purpose). |

## Related

- [`DELETE /v2/media/simulations/{id}`](./delete-media-simulations-id.md) — the canonical route
- [`GET /v2/shows/simulations`](./get-shows-simulations.md), [`POST /v2/shows/simulate`](./post-shows-simulate.md)
- [`show_simulations`](../database/show_simulations.md)
