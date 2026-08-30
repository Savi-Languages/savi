# `GET /v2/chat/sessions/{id}`

> New here? See the [concepts primer](../README.md).

> One saved scene, with its transcript — what reopening a scene reads.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/chat.rs::get_session`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The metadata fields of [`GET /v2/chat/sessions`](./get-chat-sessions.md), plus `transcript` (the head) and `parts` (the turns). |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id, **or another user's scene**. |
| `501 Not Implemented` | No object store configured. |

## Behaviour

- **`transcript` is `null` when the object is missing.** A row can outlive its object — a failed write, a manual cleanup — and saying "this scene has no transcript" beats a 500 on the resume list. The client shows the scene as unopenable rather than restoring half of it.
- **Another user's scene is 404, not 403.** Deliberately indistinguishable from an unknown id: 403 would confirm that a scene exists.
- The transcript is returned exactly as it was stored. The server never reads inside it — its shape is the client's business.
- **`parts` is the turns, in order** (SV-10). A scene is stored as a head object plus one object per turn (see [`POST /v2/chat/sessions/{id}/turns`](./post-chat-sessions-id-turns.md)); this returns them unmerged and the **client** concatenates. Keeping the merge on the client is what lets the transcript's shape stay entirely the client's business — a cloud that cannot read a conversation cannot leak one it did not mean to.
- **A missing part is `null` in place**, never dropped. Dropping it would shift every later turn up and silently rewrite what was said; `null` says "turn 3 is gone" and leaves the rest intact, which the client can render around.
- **A scene saved before the split** has its whole transcript in `transcript` and an empty `parts`. No backfill was needed — those rows carry `part_count = 0`, and the same read path serves both.

## Related

- [`POST /v2/chat/sessions`](./post-chat-sessions.md), [`GET /v2/chat/sessions`](./get-chat-sessions.md), [`DELETE /v2/chat/sessions/{id}`](./delete-chat-sessions-id.md)
