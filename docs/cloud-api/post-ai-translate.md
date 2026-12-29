# `POST /v2/ai/translate`

> New here? See the [concepts primer](../README.md).

> Translate text via the cloud AI proxy — **DeepL first, LLM fallback** — with the same multi-provider structure as [`/v2/ai/chat`](./post-ai-chat.md). The cloud holds every key (DeepL + LLM); clients hold none. This is the seam glossing / single-word translation (SV-12 / SV-13) consumes: labelling a target-language word in the user's known language.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/ai/translation.rs::translate`

## Request

Path params: None. Query params: None. JSON body:

| Field | Type | Notes |
| --- | --- | --- |
| `text` | string | Required, non-empty. A word or short phrase. |
| `targetLang` | string | Required. e.g. `en`, `es`, `ja` — mapped to DeepL codes (`en` → `EN-US`). |
| `sourceLang` | string? | Optional; auto-detected when omitted. |
| `context` | string? | Optional. Additional context that **influences** the translation but is **not itself translated or returned** — e.g. the full subtitle line (± neighbours) when glossing a single word (SV-12/SV-13). Passed to DeepL's [`context` parameter](https://developers.deepl.com/docs/api-reference/translate) (not billed) and woven into the LLM-fallback prompt. Absent → context-free. |

```json
{ "text": "banco", "targetLang": "en", "sourceLang": "es", "context": "Me senté en el banco del río." }
```

> DeepL exposes no word-level alignment, so "translate the whole sentence and extract one word" is not possible; `context` is the supported mechanism for a context-aware single-word gloss.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "text": "…", "provider": "deepl", "detectedSourceLang": "ES" }`. `provider` is `deepl` or `llm:<provider>`; `detectedSourceLang` is present only when DeepL served it. |
| `400 Bad Request` | `text` empty or `targetLang` missing. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `502 Bad Gateway` | All translation providers failed (or none configured). |
| `501 Not Implemented` | No AI/translation provider configured on this deployment. |

## Behaviour

- **DeepL chain:** the keys in `DEEPL_API_KEYS` are tried in order; a `:fx` key uses the free host, else the pro host. A **456** (quota / character-limit exhausted) or `403` (bad key) falls straight through to the next key; a `429`/`5xx` is retried once first.
- **LLM fallback:** once every DeepL key is exhausted, the [chat chain](./post-ai-chat.md) translates with a translation prompt (fast profile). The response `provider` is then `llm:<provider>` and `detectedSourceLang` is absent.

### The user's own keys come first (SV-10)

If the user has stored their own DeepL keys, those are tried **before** savi's, with the same quota-fallthrough loop. The LLM fallback likewise runs the user's chat providers ahead of savi's — see [`POST /v2/ai/chat`](./post-ai-chat.md) → "The user's own keys come first" for the ordering rules and the caching window.

## Related

- [`POST /v2/api-keys`](./post-api-keys.md) — where a user stores their own DeepL or LLM key
- [`POST /v2/ai/chat`](./post-ai-chat.md) — the LLM chat proxy this falls back to
- `packages/ui/src/lib/api.ts::translate` and `apps/extension/src/savi/cloud-client.ts::translate` — the client seams
