# `DELETE /v2/shows/simulations/{id}`

> New here? See the [concepts primer](../README.md).

> Remove one simulation from the watchlist (SV-30). Its genres and gains cascade with it — derived data, freely deletable.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/shows.rs::delete_simulation`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true }` |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id — or another user's (indistinguishable on purpose). |

## Related

- [`GET /v2/shows/simulations`](./get-shows-simulations.md), [`POST /v2/shows/simulate`](./post-shows-simulate.md)
- [`show_simulations`](../database/show_simulations.md)
