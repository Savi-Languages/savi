# `POST /v2/ai/chat`

> New here? See the [concepts primer](../README.md).

> Proxy an LLM chat completion through the cloud's multi-provider fallback chain. The cloud is the **sole holder of AI API keys** (SV-16): callers send messages and get back a completion; no LLM key lives in any client (extension, daemon, web/desktop).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/ai.rs::chat`

## Request

Path params: None. Query params: None. JSON body:

| Field | Type | Notes |
| --- | --- | --- |
| `messages` | `{ role, content }[]` | Required, non-empty. `role` is `system` / `user` / `assistant`. |
| `maxTokens` | number? | Completion budget (default 2048, hard cap 4096). |
| `profile` | `"quality"` \| `"fast"`? | Provider ordering. `fast` pulls Groq/Cerebras first (sub-second, for interactive segment/explain); `quality` (default) keeps the configured order — OpenRouter's Qwen first — for card enrichment + the episode gist. |

```json
{ "messages": [{ "role": "user", "content": "Explain は in 猫は寝る" }], "profile": "fast" }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "text": "…", "provider": "groq", "model": "llama-3.3-70b-versatile" }`. `provider`/`model` identify which key served it. |
| `400 Bad Request` | `messages` is empty. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `502 Bad Gateway` | Every configured provider failed (or none is configured). |
| `501 Not Implemented` | No AI provider configured on this deployment. |

## Behaviour

- Fallback chain **OpenRouter → Gemini → Groq → Cerebras → OpenAI → Anthropic**, each enabled only when its key (env var / Secret Manager) is present. A transient error (429/5xx) is retried once before falling through to the next provider.
- Keys never leave the cloud. The daemon reaches this endpoint by **relaying the caller's Supabase JWT** (it verified that same token on the inbound `/v2/segment` · `/v2/explain` · `/v2/anki/mine` request); the daemon holds no key of its own.

## Related

- [`POST /v2/ai/translate`](./post-ai-translate.md) — DeepL-first translation over the same chain
- Daemon consumers of the chat proxy: `/v2/segment`, `/v2/explain`, `/v2/anki/mine` (see `../daemon-api/`)
