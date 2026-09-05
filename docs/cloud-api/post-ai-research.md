# `POST /v2/ai/research`

Authenticated web research using the server's configured OpenRouter key. Used by
Netflix import review to investigate alternate season numbering and split specials.
Ordinary `/v2/ai/chat` and its fallback chain are unchanged.

- Handler: `crates/savi-cloud/src/ai.rs::research`
- Auth: Supabase JWT, `Authorization: Bearer <jwt>`.
- Body: `{ "messages": [{ "role": "user", "content": "Research this numbering difference..." }] }`.
- Limits: 1–4 user/system messages, at most 60,000 UTF-8 bytes of content; one web
  search request with at most five results, a 2,000-token completion, and 50-second
  upstream timeout. Client `profile`/`maxTokens` fields do not change these limits.
- Provider: first configured OpenRouter model, same server key; `web` plugin,
  Exa engine. Search is billed by the provider. No ungrounded-provider fallback.
- Response: `{ "text": "...", "truncated": false, "sources": [{ "url": "https://...", "title": "..." }] }`.
  Sources are deduplicated HTTPS links from provider `url_citation` annotations,
  never extracted from model-written text. At most five are returned. An empty
  source list is possible and does not establish evidence for a numbering change.
- Status: 400 invalid/oversized messages; 401 unauthenticated; 501 missing AI or
  OpenRouter configuration; 502 research failure. Truncation is explicit; clients
  must discard incomplete responses and permit retries.

Research and cited pages are untrusted content. Citation presence establishes
source provenance, not factual correctness or a proven Netflix-to-catalog mapping.
The importer leaves numbering-change proposals unchecked for user confirmation,
never changes runtime based on generated text, and caches research only within
one preview. It sends titles/catalog details, not profile, account or watch dates.

Reference: [OpenRouter web plugin and citation schema](https://openrouter.ai/docs/guides/features/plugins/web-search).
