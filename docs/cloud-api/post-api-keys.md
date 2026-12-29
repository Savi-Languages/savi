# `POST /v2/api-keys`

> New here? See the [concepts primer](../README.md).

> Store one of the user's third-party API keys — OpenSubtitles (SV-30) or one of their own LLM provider keys (SV-10). Multiple keys per provider are allowed: for OpenSubtitles that is the quota mitigation (free keys allow roughly 20 subtitle downloads/day; a season can eat that in one simulation), and for LLM providers it is chain ordering.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/keys.rs::post_api_key`

## Request

```json
{ "provider": "opensubtitles", "key": "abcd1234efgh", "label": "personal" }
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `provider` | string | **yes** | Must be in the whitelist (`keys.rs::PROVIDERS`): `opensubtitles`, or an LLM provider — `openrouter`, `gemini`, `groq`, `cerebras`, `openai`, `anthropic`, `deepl`. The LLM names match the provider names in `crates/savi-cloud/src/ai/configuration.rs` exactly; that string is the join between a stored row and a chain entry. |
| `key` | string | **yes** | 1–200 chars after trimming. |
| `label` | string | no | ≤ 64 chars; a display nickname ("personal", "imported from asbplayer"). |
| `model` | string | no | ≤ 128 chars. Which model to spend this key on (`claude-opus-5`, `gpt-5`, …). Omitted = savi's default for that provider. **400** if given for `opensubtitles`, where it is meaningless. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The created row, same shape as one element of [`GET /v2/api-keys`](./get-api-keys.md)'s `keys`. |
| `400 Bad Request` | Unknown provider, empty/oversized key, oversized label. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `409 Conflict` | `code: "key_limit_reached"`: already 3 keys for this provider, or 12 in all. Every stored key is a hop in the user's chain, tried (and retried) on every call, so the count is capped. **The cap holds under concurrency:** the count and the insert run in one transaction under a per-user advisory lock (`pg_advisory_xact_lock`), so simultaneous requests cannot each count the others' keys as absent. A count in the handler followed by a separate insert let 16 parallel POSTs store 16 keys. |
| `501 Not Implemented` | An LLM provider key on a deployment with no `SAVI_KEY_SEAL_SECRET`. Nothing is stored — see Behaviour. |

## Behaviour

- The id is server-assigned (UUID); `createdAtMs` is server-stamped; `exhaustedUntilMs` starts at 0.
- No dedup: adding the same key twice stores two rows (harmless — rotation just tries it twice). Delete the extra.
- **An LLM key is sealed before it is stored, and the response is already masked** — the created row has the same shape `GET` will later report, so a client never sees a value it cannot see again. There is no read-back path.
- **Missing sealing secret is 501, never a plaintext fallback.** Storing a billing credential in the clear is not a degraded mode, so a deployment without `SAVI_KEY_SEAL_SECRET` refuses the write outright. The user is unaffected otherwise: with no key of their own, AI calls simply use savi's env-configured chain.

## Related

- [`GET /v2/api-keys`](./get-api-keys.md), [`DELETE /v2/api-keys/{id}`](./delete-api-keys-id.md)
- [`api_keys`](../database/api_keys.md) — the table
- [`POST /v2/ai/chat`](./post-ai-chat.md), [`POST /v2/ai/translate`](./post-ai-translate.md) — where a stored LLM key is spent
