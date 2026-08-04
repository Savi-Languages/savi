# `GET /v2/api-keys`

> New here? See the [concepts primer](../README.md).

> The user's own third-party API keys (SV-30) — OpenSubtitles today. Returns the **raw keys**: they are the user's own credentials, roamed to the user's own clients (the extension's subtitle fallback consumes one client-side).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/keys.rs::get_api_keys`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `provider` | string | no | Filter to one provider (`opensubtitles`). Omitted = all. |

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
      "label": "personal",
      "exhaustedUntilMs": 0,
      "createdAtMs": 1785312000000
    }
  ]
}
```

| Field | Notes |
| --- | --- |
| `key` | The raw key, verbatim. Deliberate — see Behaviour. |
| `exhaustedUntilMs` | `0` = usable. Otherwise the key hit its provider quota and the subtitle fetch path skips it until this UTC instant (OpenSubtitles resets at UTC midnight). |

## Behaviour

- **Oldest first** — the same order the subtitle fetch path rotates through, so the list reads as "which key is tried first".
- **Raw key readback is not a hard-constraint-#4 violation.** That rule covers SAVI'S provider keys (LLM/DeepL/TMDB — env-only, never leave the server). These are keys the *user* holds with a third-party service, stored so their own clients can use them — the exact posture the old `openSubtitlesApiKey` roaming setting had, now with multiple keys and quota state per key.
- The UI masks keys in the settings list; masking is presentation, not protection.

## Related

- [`POST /v2/api-keys`](./post-api-keys.md), [`DELETE /v2/api-keys/{id}`](./delete-api-keys-id.md)
- [`api_keys`](../database/api_keys.md) — the table
