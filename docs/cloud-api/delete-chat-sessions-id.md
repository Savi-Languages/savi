# `DELETE /v2/chat/sessions/{id}`

> New here? See the [concepts primer](../README.md).

> Remove one saved scene — the row **and** the transcript.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/chat.rs::delete_session`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true }` |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id, **or another user's scene** — indistinguishable on purpose. |
| `501 Not Implemented` | No object store configured. |

## Behaviour

- **The object is deleted FIRST, then the row.** Dropping the row first would orphan the conversation in the bucket with nothing left pointing at it — precisely the failure a delete button exists to prevent. If the object delete fails, the row survives and the delete can be retried.
- Deleting is the only way a stored transcript goes away, and it is the promise the first-use disclosure makes. There is no soft delete and no tombstone.
- **Every key is derived from the caller, never read from the row.** Both head locations (`head.json`, and the pre-split `<id>.json`) are deleted, because a scene saved before the split and re-saved after it has both. A row whose `object_key` was pointed at someone else's scene cannot reach it: the keys come from the verified user id.
- **Every part goes, not just the head.** A scene is a head object plus `part_count` turn objects; the parts are deleted first and the head last, because `part_count` lives on the row — losing the head while the row survives is recoverable, where a head deleted before its parts leaves objects nothing points at.
- **Learning events are unaffected.** The encounters a scene produced are append-only history in `token_encounters`; deleting the scene removes the conversation, not the fact that you met those words. That asymmetry is deliberate — hard constraint #3 forbids editing the event log, and the disclosure promises the *transcript* is deletable, not the vocabulary progress.

## Related

- [`POST /v2/chat/sessions`](./post-chat-sessions.md), [`GET /v2/chat/sessions`](./get-chat-sessions.md), [`GET /v2/chat/sessions/{id}`](./get-chat-sessions-id.md)
- [`chat_sessions`](../database/chat_sessions.md) — the table
