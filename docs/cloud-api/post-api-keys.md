# `POST /v2/api-keys`

> New here? See the [concepts primer](../README.md).

> Store one of the user's third-party API keys (SV-30). Multiple keys per provider are allowed — that is the OpenSubtitles quota mitigation (free keys allow roughly 20 subtitle downloads/day; a season can eat that in one simulation).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/keys.rs::post_api_key`

## Request

```json
{ "provider": "opensubtitles", "key": "abcd1234efgh", "label": "personal" }
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `provider` | string | **yes** | Must be in the whitelist (`keys.rs::PROVIDERS` — `opensubtitles` today). |
| `key` | string | **yes** | 1–200 chars after trimming. |
| `label` | string | no | ≤ 64 chars; a display nickname ("personal", "imported from asbplayer"). |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The created row, same shape as one element of [`GET /v2/api-keys`](./get-api-keys.md)'s `keys`. |
| `400 Bad Request` | Unknown provider, empty/oversized key, oversized label. |
| `401 Unauthorized` | Missing/invalid JWT. |

## Behaviour

- The id is server-assigned (UUID); `createdAtMs` is server-stamped; `exhaustedUntilMs` starts at 0.
- No dedup: adding the same key twice stores two rows (harmless — rotation just tries it twice). Delete the extra.

## Related

- [`GET /v2/api-keys`](./get-api-keys.md), [`DELETE /v2/api-keys/{id}`](./delete-api-keys-id.md)
- [`api_keys`](../database/api_keys.md) — the table
