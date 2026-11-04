# Table: `api_keys`

> New here? See the [concepts primer](../README.md).

> The user's own keys for third-party services — OpenSubtitles (SV-30) and, since SV-10, their own LLM provider keys. Provider-typed rows, NOT the settings KV: multiple keys per provider with per-key quota state, which a key-value pair couldn't express.

- **Lives in:** cloud Postgres only (savi-cloud)
- **Defined in:** `crates/savi-cloud/migrations/0008_show_selector.sql` (+ `0027_api_keys_sealed.sql`, `0028_api_keys_model.sql`)
- **Status:** active
- **Append-only / mutable:** **mutable** — user-managed credentials (add/delete), plus one server-written field (`exhausted_until_ms`, quota bookkeeping). Not an event stream; hard constraint #3 doesn't apply.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Server-assigned UUID. |
| `user_id` | TEXT | no | Owner. Every read/write is user-scoped. |
| `provider` | TEXT | no | The integration axis: `opensubtitles`, plus the LLM providers `openrouter` / `gemini` / `groq` / `cerebras` / `openai` / `anthropic` / `deepl`. A future integration is a new value (whitelisted in `keys.rs::PROVIDERS`), not a schema change. |
| `key_value` | TEXT | no | The credential. **Plaintext** when `sealed` is false; base64 of an AES-256-GCM blob when true — see Semantics. |
| `label` | TEXT | yes | Display nickname (≤ 64 chars). |
| `exhausted_until_ms` | BIGINT | no (default `0`) | `0` = usable. Set to the provider's quota-reset instant (OpenSubtitles: next UTC midnight) when a download hits the quota; the fetch path skips the key until then. |
| `created_at_ms` | BIGINT | no | Server-stamped. Rotation order is oldest-first. |
| `sealed` | BOOLEAN | no (default `false`) | `key_value` is ciphertext, not the key (SV-10). True for every LLM provider. Added additively with a DEFAULT, so an older cloud reads a migrated database unchanged. |
| `model` | TEXT | yes | Which model to spend this key on (SV-10). `NULL` = savi's default for the provider, so "my billing, savi's model choice" needs no decision. On the row rather than in the settings KV because it is a property of the key — two OpenAI keys can target different models — and because the chain is assembled on the `/v2/gloss` hot path, where a second table lookup would double the per-call cost. |

## Indexes

- `api_keys_pkey (id)`
- `idx_api_keys_user_provider (user_id, provider, created_at_ms)` — the fetch path's "this user's usable keys for provider X, oldest first". The LLM chain reads the same rows in the reverse direction (newest key first, SV-10); the index serves both.

## Semantics

- **Two classes of key, discriminated by `sealed`.** OpenSubtitles rows stay **plaintext by decision** (SV-30 plan, founder-approved): low-sensitivity, user-replaceable consumer keys that must be handed BACK to the user's clients in plaintext anyway, since the extension's OpenSubtitles fallback is what spends them. That entry ended "revisit if a genuinely sensitive provider ever lands here" — SV-10 is that revisit.
- **LLM provider rows are sealed at rest.** A provider key is a *billing* credential, and nothing outside the cloud ever needs its value: the cloud runs the chain itself, so no client is served by reading it back. Those rows are sealed with AES-256-GCM (`savi-cloud::crypto`) and read back masked. Two specifics matter:
  - **Its own secret, `SAVI_KEY_SEAL_SECRET`** — not `DRIVE_TOKEN_KEY`, so rotating one credential class does not invalidate the other. Unset (or malformed) means storing an LLM key answers **501**; there is deliberately no plaintext fallback.
  - **AAD-bound to `user_id|provider|id`.** The blob alone is self-contained, so without this anyone with DB *write* access could relocate a sealed value to another row — onto another user, or from a cheap provider onto an expensive one. With it, a moved blob fails its GCM tag check instead of opening.
- **Row-level security is on, with no policies** (`0031_rls_chat_sessions_api_keys.sql`). The cloud connects as the table owner and is unaffected; Supabase's Data API roles see no rows and can write none, so the anon key that ships in the web bundle cannot reach these credentials even if the Data API exposes `public`.
- **This is encryption at rest, not E2EE.** A stolen database dump is useless without the env secret; anyone who can read the deployed service's environment can still decrypt. That is the standing project position (see CLAUDE.md's "no E2EE for now"), and the honest description of what the sealing buys.
- **Not Savi's keys.** Hard constraint #4 (no API keys in the desktop binary; LLM keys env-only) is about SAVI'S provider credentials. This table is the user's own — the successor of the `openSubtitlesApiKey` roaming *setting*, promoted to typed rows for multi-key rotation.
- **Quota rotation** lives in the subtitle-fetch path: try keys oldest-first, skip `exhausted_until_ms > now`, mark on a quota response (406/429 from OpenSubtitles), answer 429 only when every key is exhausted. Transport failures never mark a key.

## Related

- [`GET /v2/api-keys`](../cloud-api/get-api-keys.md), [`POST /v2/api-keys`](../cloud-api/post-api-keys.md), [`DELETE /v2/api-keys/{id}`](../cloud-api/delete-api-keys-id.md)
- [`POST /v2/media/subtitles`](../cloud-api/post-media-subtitles.md) — the consumer (rotation)
