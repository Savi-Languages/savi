# `POST /v2/chat/sessions`

> New here? See the [concepts primer](../README.md).

> Save (or replace) a situation-practice scene's HEAD (SV-10). Metadata to Postgres, the brief to object storage. Turns are appended separately.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/chat/write.rs::post_session`

## Request

```json
{
  "id": "9f2c…",
  "lang": "es",
  "title": "Check-in",
  "goal": "Check the suitcase through to Madrid.",
  "targetLemmas": ["maleta", "facturar"],
  "coveredLemmas": ["maleta"],
  "turnCount": 4,
  "outcome": null,
  "startedAtMs": 1785312000000,
  "endedAtMs": null,
  "transcript": { "brief": {}, "lines": [], "surfaced": {}, "glossed": {} }
}
```

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | **yes** | Client-generated UUID. **1–64 characters of letters, digits, `-` or `_`** — it becomes part of the storage path, so anything else is a `400`. Re-posting the same id REPLACES the scene; that is how a scene in progress is saved. Ids are scoped to the owner, so two users' ids never collide. |
| `lang` | string | **yes** | The learning language. |
| `title` / `goal` | string | **yes** | From the scene brief; shown in the resume list. |
| `targetLemmas` / `coveredLemmas` | string[] | no | The word plan and what surfaced. Stored comma-joined: a scene plans a dozen lemmas at most, nothing joins on them, and the list only shows a count. |
| `turnCount` | integer | no | Completed learner turns. |
| `outcome` | string \| null | no | `succeeded` \| `failed` \| `abandoned`; `null` while still in play. |
| `transcript` | object | **yes** | The scene's **head**: its brief and opening lines. Opaque to the server — stored verbatim at `chat/<user_id>/<id>/head.json` and never read into. Everything after turn 0 is appended by [`POST /v2/chat/sessions/{id}/turns`](./post-chat-sessions-id-turns.md), not resent here. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The saved metadata row (same shape as one element of [`GET /v2/chat/sessions`](./get-chat-sessions.md)). |
| `400 Bad Request` | Missing `lang`, an `id` outside the allowed character set, or an unserializable transcript. |
| `410 Gone` | `code: "scene_deleted"`: this scene was deleted (here or on another device). Nothing is written, and a head that raced the delete is removed again. **Do not retry** — a client that re-saves the head is how a deleted scene used to come back. |

## Re-planning a scene

"Keep going" replans a scene, which rewrites the brief — so this route is called again for an existing scene. The row's `part_count` is **never lowered** by that write (`GREATEST` in SQL, mirrored in the in-memory store): resetting it would leave every turn already appended unreadable *and* undeletable, since `part_count` is the only record of how many objects exist.
| `401 Unauthorized` | Missing/invalid JWT. |
| `403 Forbidden` | `code: "consent_required"`: the scene-practice disclosure is not accepted on this account. Enforced here, not only in the UI. |
| `413 Payload Too Large` | Transcript above 1 MB. A long scene is a few tens of KB. |
| `501 Not Implemented` | No object store configured. Scenes are still playable — just not saved. |

## Behaviour

- **The object is written BEFORE the row.** A row pointing at nothing is a scene that lists but will not open; an object with no row is invisible and harmless. The ordering fails in the direction that leaves nothing broken on screen.
- **Saved every turn, and at turn 0.** A turn is the unit a learner would be annoyed to lose, and it already costs a round trip, so one more is not felt. Saving at 0 means an abandoned scene still appears in the list.
- **The client never awaits the save.** A scene that refused to continue because a save failed would be a worse outcome than losing the save.
- The object key is `chat/<user_id>/<session_id>/head.json`, namespaced by owner so a listing or cleanup can never mix two people's conversations.
- **A deleted scene stays deleted.** The row write is an upsert that refuses a tombstone (`WHERE deleted_at_ms IS NULL`) in the same statement, so a head write racing a [`DELETE`](./delete-chat-sessions-id.md) either lands before it (and is deleted with the rest) or is refused with `410` and removes the object it had just put.

## Related

- [`GET /v2/chat/sessions`](./get-chat-sessions.md), [`GET /v2/chat/sessions/{id}`](./get-chat-sessions-id.md), [`DELETE /v2/chat/sessions/{id}`](./delete-chat-sessions-id.md)
- [`chat_sessions`](../database/chat_sessions.md) — the table
