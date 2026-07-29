# `DELETE /v2/api-keys/{id}`

> New here? See the [concepts primer](../README.md).

> Remove one of the user's stored third-party API keys (SV-30).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/keys.rs::delete_api_key`

## Request

| Path | Notes |
| --- | --- |
| `id` | The key's id from [`GET /v2/api-keys`](./get-api-keys.md). |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true }` |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id — or another user's (deliberately indistinguishable). |

## Related

- [`GET /v2/api-keys`](./get-api-keys.md), [`POST /v2/api-keys`](./post-api-keys.md)
- [`api_keys`](../database/api_keys.md) — the table
