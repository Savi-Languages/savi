# `DELETE /v2/media/simulations/{id}`

> New here? See the [concepts primer](../README.md).

> Remove one simulation from the watchlist (SV-30, widened to films SV-48). Its genres and gains cascade with it — derived data, freely deletable. **This route and [`DELETE /v2/shows/simulations/{id}`](./delete-shows-simulations-id.md) are the same handler** — see the [alias table](./README.md#legacy-v2shows-aliases-sv-48).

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

- [`DELETE /v2/shows/simulations/{id}`](./delete-shows-simulations-id.md) — the legacy alias
- [`GET /v2/media/simulations`](./get-media-simulations.md), [`POST /v2/media/simulate`](./post-media-simulate.md)
- [`show_simulations`](../database/show_simulations.md)
