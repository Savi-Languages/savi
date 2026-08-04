# Table: `api_keys`

> New here? See the [concepts primer](../README.md).

> The user's own keys for third-party services (SV-30) — OpenSubtitles today. Provider-typed rows, NOT the settings KV: multiple keys per provider with per-key quota state, which a key-value pair couldn't express.

- **Lives in:** cloud Postgres only (savi-cloud)
- **Defined in:** `crates/savi-cloud/migrations/0008_show_selector.sql`
- **Status:** active
- **Append-only / mutable:** **mutable** — user-managed credentials (add/delete), plus one server-written field (`exhausted_until_ms`, quota bookkeeping). Not an event stream; hard constraint #3 doesn't apply.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Server-assigned UUID. |
| `user_id` | TEXT | no | Owner. Every read/write is user-scoped. |
| `provider` | TEXT | no | The extension axis: `opensubtitles` today; a future integration is a new value (whitelisted in `keys.rs::PROVIDERS`), not a schema change. |
| `key_value` | TEXT | no | The key, **plaintext** — see Semantics. |
| `label` | TEXT | yes | Display nickname (≤ 64 chars). |
| `exhausted_until_ms` | BIGINT | no (default `0`) | `0` = usable. Set to the provider's quota-reset instant (OpenSubtitles: next UTC midnight) when a download hits the quota; the fetch path skips the key until then. |
| `created_at_ms` | BIGINT | no | Server-stamped. Rotation order is oldest-first. |

## Indexes

- `api_keys_pkey (id)`
- `idx_api_keys_user_provider (user_id, provider, created_at_ms)` — the fetch path's "this user's usable keys for provider X, oldest first".

## Semantics

- **Plaintext by decision (SV-30 plan, founder-approved).** These are low-sensitivity, user-replaceable consumer keys that must be handed BACK to the user's clients in plaintext anyway (the extension's OpenSubtitles fallback consumes one). Sealing them the way `drive_tokens` seals refresh tokens would couple this feature to `DRIVE_TOKEN_KEY` (or mint a second seal key) and buy nothing — the threat model is the database itself, which already holds the user's transcripts. Revisit if a genuinely sensitive provider ever lands here.
- **Not Savi's keys.** Hard constraint #4 (no API keys in the desktop binary; LLM keys env-only) is about SAVI'S provider credentials. This table is the user's own — the successor of the `openSubtitlesApiKey` roaming *setting*, promoted to typed rows for multi-key rotation.
- **Quota rotation** lives in the subtitle-fetch path: try keys oldest-first, skip `exhausted_until_ms > now`, mark on a quota response (406/429 from OpenSubtitles), answer 429 only when every key is exhausted. Transport failures never mark a key.

## Related

- [`GET /v2/api-keys`](../cloud-api/get-api-keys.md), [`POST /v2/api-keys`](../cloud-api/post-api-keys.md), [`DELETE /v2/api-keys/{id}`](../cloud-api/delete-api-keys-id.md)
- [`POST /v2/shows/episode-subtitles`](../cloud-api/post-shows-episode-subtitles.md) — the consumer (rotation)
