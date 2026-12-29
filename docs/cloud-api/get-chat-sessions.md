# `GET /v2/chat/sessions`

> New here? See the [concepts primer](../README.md).

> The resume list: this user's saved scenes, newest first. **Metadata only** — no transcripts.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/chat/read.rs::get_sessions`

## Request

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | no | Filter to one learning language. Omitted = all. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "sessions": [...] }`, possibly empty. |
| `401 Unauthorized` | Missing/invalid JWT. |

```json
{
  "sessions": [
    {
      "id": "9f2c…",
      "lang": "es",
      "title": "Check-in",
      "goal": "Check the suitcase through to Madrid.",
      "targetLemmas": ["maleta", "facturar"],
      "coveredLemmas": ["maleta"],
      "turnCount": 4,
      "outcome": "succeeded",
      "startedAtMs": 1785312000000,
      "endedAtMs": 1785312600000,
      "updatedAtMs": 1785312600000
    }
  ]
}
```

## Behaviour

- **Deleted scenes are not listed.** A delete leaves a text-free tombstone row (see [`chat_sessions`](../database/chat_sessions.md)); the query filters `deleted_at_ms IS NULL`.

- **Newest first**, by `startedAtMs`. That is the order a resume list wants and the order the index is built for.
- **No transcript rides along.** That is the entire reason the transcript lives in object storage: a listing of a hundred scenes would otherwise carry a hundred conversations.
- Scoped to the caller's own `user_id`, taken from the verified JWT and never from the request.

## Related

- [`GET /v2/chat/sessions/{id}`](./get-chat-sessions-id.md) — one scene, with its transcript
- [`POST /v2/chat/sessions`](./post-chat-sessions.md), [`DELETE /v2/chat/sessions/{id}`](./delete-chat-sessions-id.md)
