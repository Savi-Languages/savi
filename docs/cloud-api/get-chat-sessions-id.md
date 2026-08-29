# `GET /v2/chat/sessions/{id}`

> New here? See the [concepts primer](../README.md).

> One saved scene, with its transcript — what reopening a scene reads.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/chat.rs::get_session`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The metadata fields of [`GET /v2/chat/sessions`](./get-chat-sessions.md), plus `transcript`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `404 Not Found` | Unknown id, **or another user's scene**. |
| `501 Not Implemented` | No object store configured. |

## Behaviour

- **`transcript` is `null` when the object is missing.** A row can outlive its object — a failed write, a manual cleanup — and saying "this scene has no transcript" beats a 500 on the resume list. The client shows the scene as unopenable rather than restoring half of it.
- **Another user's scene is 404, not 403.** Deliberately indistinguishable from an unknown id: 403 would confirm that a scene exists.
- The transcript is returned exactly as it was stored. The server never reads inside it — its shape is the client's business.

## Related

- [`POST /v2/chat/sessions`](./post-chat-sessions.md), [`GET /v2/chat/sessions`](./get-chat-sessions.md), [`DELETE /v2/chat/sessions/{id}`](./delete-chat-sessions-id.md)
