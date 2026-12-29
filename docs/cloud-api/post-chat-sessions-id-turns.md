# `POST /v2/chat/sessions/{id}/turns`

> New here? See the [concepts primer](../README.md).

> Append one turn to a saved scene (SV-10). Constant-size whatever the scene's length.

- **Auth:** Supabase JWT (`Authorization: Bearer …`). The owner is taken from the token, never the body.
- **Implemented in:** [`crates/savi-cloud/src/chat/write.rs`](../../crates/savi-cloud/src/chat/write.rs)

## Why this exists

A scene's transcript used to be re-uploaded in full on every turn. That is O(turns²) bytes over a scene, it puts a request that grows with the conversation on the critical path of a learner on a slow link, and a failed save loses the whole scene rather than one turn.

So the transcript is stored as a **head** object (the brief and the scene's opening lines, written by [`POST /v2/chat/sessions`](./post-chat-sessions.md)) plus **one object per turn** under the same prefix:

```
chat/<user_id>/<session_id>/head.json
chat/<user_id>/<session_id>/t0.json
chat/<user_id>/<session_id>/t1.json
```

## Request

```json
{
  "seq": 3,
  "part": { "lines": [ … ], "surfaced": { … }, "glossed": { … } },
  "coveredLemmas": ["maleta"],
  "turnCount": 4,
  "outcome": null,
  "endedAtMs": null
}
```

| Field | Notes |
|---|---|
| `seq` | Turn index from zero — the scene's turn count *before* this turn resolved. `0 ≤ seq < 500`; outside that is `400`. |
| `part` | The turn itself. **Opaque to this service**, exactly like the head: the shape is the client's business and nothing here reads inside it. |
| `coveredLemmas`, `turnCount`, `outcome`, `endedAtMs` | The mutable metadata, refreshed on the row. |

## Response

`200 OK` — the updated [`ChatSessionDto`](./get-chat-sessions.md), metadata only.

## Semantics

- **Idempotent on `seq`.** Re-posting a turn replaces its object rather than adding one, so a retried save cannot double the conversation. Same rule the event log follows, keyed on the turn index instead of a UUID.
- **`403 consent_required`** until the scene-practice disclosure is accepted on the account, as for [`POST /v2/chat/sessions`](./post-chat-sessions.md).
- **A turn never brings back a deleted scene, and never outlives it.** The row write is `UPDATE … WHERE deleted_at_ms IS NULL`, so a turn racing a [`DELETE`](./delete-chat-sessions-id.md) lands wholly before the delete's stamp (its part is counted, and the delete removes it) or wholly after: it answers **`410 scene_deleted`** and removes the object it just wrote, which may have landed after the delete's own cleanup. A refused turn still raises the tombstone's `part_count`, so if that removal fails (`500 scene_delete_incomplete`), repeating the `DELETE` finds the part.
- **`404` and `410` mean different things to a client.** `404`: the scene does not exist, usually because its head has not landed yet, so writing the head and retrying is right. `410`: it was deleted on purpose, so nothing should recreate it.
- **The scene must already exist** → `404` otherwise. A turn with no head is a transcript with no beginning, and creating one implicitly would hide a client that never saved the scene.
- **Another user's scene is `404`, not `403`** — the same non-disclosure the rest of these routes follow.
- **Object before row.** `part_count` is the *only* record of how many parts exist, so a count that outran its objects would make the whole scene unreadable; an object the count has not reached yet is simply not read.
- **`part_count` never goes down**, including when [`POST /v2/chat/sessions`](./post-chat-sessions.md) rewrites the head on a re-plan. Resetting it would leave every appended turn unreadable *and* undeletable.
- **`413`** above 1 MiB for one turn.
- **`501`** when the deployment has no object store (`SAVI_OBJECTS_*` unset). Scenes stay playable; they are just not saved.

## Related

- [`POST /v2/chat/sessions`](./post-chat-sessions.md) — writes the head
- [`GET /v2/chat/sessions/{id}`](./get-chat-sessions-id.md) — head + parts, for resume
- [`chat_sessions`](../database/chat_sessions.md) — where `part_count` lives
