# `GET /v2/api-keys`

> New here? See the [concepts primer](../README.md).

> The user's own third-party API keys — OpenSubtitles (SV-30) and their own LLM provider keys (SV-10). OpenSubtitles keys come back **raw**, because the client is what spends them; LLM keys come back **masked**, because the cloud is.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/keys.rs::get_api_keys`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `provider` | string | no | Filter to one provider (`opensubtitles`, `anthropic`, `openai`, `openrouter`, `gemini`, `groq`, `cerebras`, `deepl`). Omitted = all. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below; `keys` may be empty. |
| `401 Unauthorized` | Missing/invalid JWT. |

```json
{
  "keys": [
    {
      "id": "0d9b2f68-…",
      "provider": "opensubtitles",
      "key": "abcd1234efgh",
      "masked": false,
      "label": "personal",
      "exhaustedUntilMs": 0,
      "createdAtMs": 1785312000000
    },
    {
      "id": "7c41ab90-…",
      "provider": "anthropic",
      "key": "••••3f9a",
      "masked": true,
      "label": "personal",
      "model": "claude-opus-5",
      "exhaustedUntilMs": 0,
      "createdAtMs": 1785398400000
    }
  ]
}
```

| Field | Notes |
| --- | --- |
| `key` | The raw key when `masked` is false; a hint like `••••3f9a` when true. |
| `masked` | `true` for LLM providers, whose value the cloud spends and never returns. The hint is derived from the **ciphertext**, so it is stable per row and tells two keys apart without being part of either. |
| `model` | Which model this key is spent on; `null` = savi's default for the provider. |
| `exhaustedUntilMs` | `0` = usable. Otherwise the key hit its provider quota and the subtitle fetch path skips it until this UTC instant (OpenSubtitles resets at UTC midnight). |

## Behaviour

- **Oldest first** — the same order the subtitle fetch path rotates through, so for OpenSubtitles the list reads as "which key is tried first".
- **`model` on a key row is a fallback, not the setting.** Which model a provider is spent on lives in the roaming settings at `ai.model.<provider>` ([`PUT /v2/settings/{key}`](./put-settings-key.md)), because a model is a *choice* and a key is a *credential*: storing them together meant changing your mind required pasting the credential again, since a key row has no update path and never reads a key back. The column is still read when no setting exists, so keys stored before the change keep working.
- **LLM keys are spent in the OPPOSITE order.** The provider chain takes the user's rows newest-first, because adding a key is how they say "use this one" (SV-10 — see [`POST /v2/ai/chat`](./post-ai-chat.md)). This response is not re-sorted for them, since one endpoint serves both classes; a client listing LLM keys should reverse by `createdAtMs` so the screen agrees with the chain. `packages/ui`'s `inPrecedenceOrder()` is that reversal.
- **Raw key readback is not a hard-constraint-#4 violation.** That rule covers SAVI'S provider keys (LLM/DeepL/TMDB — env-only, never leave the server). These are keys the *user* holds with a third-party service, stored so their own clients can use them — the exact posture the old `openSubtitlesApiKey` roaming setting had, now with multiple keys and quota state per key.
- **Who spends the key decides whether it comes back.** OpenSubtitles is spent *client-side* (the extension's subtitle fallback), so masking it would break the feature — there, masking is presentation, not protection. An LLM key is spent *server-side*: the cloud runs the provider chain, so returning the value would widen its blast radius for nothing. Those are sealed at rest and only ever answered masked, and there is no endpoint anywhere that reveals one after it is stored. Replacing a key means adding a new one and deleting the old.

## Related

- [`POST /v2/api-keys`](./post-api-keys.md), [`DELETE /v2/api-keys/{id}`](./delete-api-keys-id.md)
- [`api_keys`](../database/api_keys.md) — the table
