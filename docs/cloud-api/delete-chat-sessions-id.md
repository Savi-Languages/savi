# `DELETE /v2/chat/sessions/{id}`

> New here? See the [concepts primer](../README.md).

> Remove one saved scene: tombstone the row, delete the transcript.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/chat/write.rs::delete_session`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "ok": true }`. Also for a scene already deleted: the route is idempotent, and repeating it is how a cleanup that failed part-way is finished. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id, **or another user's scene** — indistinguishable on purpose. |
| `500` `scene_delete_incomplete` | An object would not delete. The scene is already gone from the list and from `GET`; repeat the `DELETE` to finish. |
| `501 Not Implemented` | No object store configured. |

## Behaviour

- **The row is tombstoned FIRST, then the objects go.** One statement sets `deleted_at_ms`, wipes `title`, `goal` and both lemma lists, and returns `part_count`; the parts and heads are deleted after it. Writers ([`POST /v2/chat/sessions`](./post-chat-sessions.md), [`…/turns`](./post-chat-sessions-id-turns.md)) only write a row whose `deleted_at_ms` is `NULL`, so after the stamp no write can count a part this cleanup does not see: one that won the race is in the returned `part_count`, and one that lost answers `410` and removes its own object. The earlier order (read `part_count`, delete the objects, drop the row) let an append slip a part in between and left it in the bucket with both requests answering 200.
- **What stays is a tombstone with no text in it** — no title, no goal, no lemmas, no transcript. It exists so the stamp has somewhere to live: writers check it, a refused append counts its part on it, and a repeated `DELETE` re-reads it to finish. Deleting is still the only way a stored transcript goes away, and it is the promise the first-use disclosure makes.
- **Every key is derived from the caller, never read from the row.** Both head locations (`head.json`, and the pre-split `<id>.json`) are deleted, because a scene saved before the split and re-saved after it has both. A row whose `object_key` was pointed at someone else's scene cannot reach it: the keys come from the verified user id.
- **Every part goes, not just the head.** A scene is a head object plus `part_count` turn objects; the parts are deleted first and the head last. The tombstone keeps `part_count`, so a retry finds every part either way.
- **Learning events are unaffected.** The encounters a scene produced are append-only history in `token_encounters`; deleting the scene removes the conversation, not the fact that you met those words. That asymmetry is deliberate — hard constraint #3 forbids editing the event log, and the disclosure promises the *transcript* is deletable, not the vocabulary progress.

## Related

- [`POST /v2/chat/sessions`](./post-chat-sessions.md), [`GET /v2/chat/sessions`](./get-chat-sessions.md), [`GET /v2/chat/sessions/{id}`](./get-chat-sessions-id.md)
- [`chat_sessions`](../database/chat_sessions.md) — the table
