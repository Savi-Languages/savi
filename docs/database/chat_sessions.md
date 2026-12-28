# Table: `chat_sessions`

> New here? See the [concepts primer](../README.md).

> Saved situation-practice scenes (SV-10) — **metadata only**. The transcript itself lives in object storage under `object_key`.

- **Lives in:** cloud Postgres only (savi-cloud)
- **Defined in:** `crates/savi-cloud/migrations/0029_chat_sessions.sql` (+ `0030` parts, `0031` RLS, `0032` tombstones)
- **Status:** active
- **Append-only / mutable:** **mutable** — a scene is saved repeatedly as it is played. See Semantics for why that does not conflict with hard constraint #3.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | Client-generated UUID. Part of the composite PRIMARY KEY; re-saving the same id replaces the row. |
| `user_id` | TEXT | no | Owner, from the verified JWT. Every read and write is user-scoped. Part of the composite PRIMARY KEY. |
| `lang` | TEXT | no | The learning language. |
| `title` | TEXT | no | From the scene brief, for the resume list. |
| `goal` | TEXT | no | What the learner was trying to achieve. |
| `target_lemmas` | TEXT | no (default `''`) | Comma-joined. A scene plans a dozen lemmas at most, nothing joins on them, and the list only shows a count — an array type would buy nothing. |
| `covered_lemmas` | TEXT | no (default `''`) | Comma-joined; which of the planned words actually surfaced. |
| `turn_count` | INTEGER | no (default `0`) | Completed learner turns. |
| `outcome` | TEXT | yes | `succeeded` \| `failed` \| `abandoned`. `NULL` while the scene is still in play. |
| `object_key` | TEXT | no | Where the scene's HEAD lives: `chat/<user_id>/<id>/head.json`. Rows written before the transcript was split point at a single whole-transcript object (`chat/<user_id>/<id>.json`) and carry `part_count = 0`. **Informational only: the cloud never reads it.** Reads and deletes derive both keys from the verified user id (see Semantics). Updated on re-save, so it does not lie either. |
| `part_count` | INTEGER | no (default `0`) | How many per-turn objects sit beside the head under the scene's prefix (`t0.json`, `t1.json`, …). Added by `0030_chat_session_parts.sql`. |
| `started_at_ms` | BIGINT | no | When the scene opened. The resume list's sort key. |
| `ended_at_ms` | BIGINT | yes | `NULL` until it ends. |
| `updated_at_ms` | BIGINT | no | Server-stamped on every save. |
| `deleted_at_ms` | BIGINT | yes | Set when the learner deleted the scene; the row is then a **tombstone** (see Semantics). `NULL` = live. Added by `0032_chat_session_tombstones.sql`. |

## Indexes

- `chat_sessions_pkey (user_id, id)` — composite deliberately. Ids are client-generated, so a global key would let one account squat another's: the colliding save becomes a silent no-op that still answers 200, leaving the writer with a scene they cannot reopen. Scoping identity to the owner makes two users' ids simply unrelated.
- `chat_sessions_user_lang_idx (user_id, lang, started_at_ms DESC)` — the resume list's exact query: this user's scenes in this language, newest first.

## Semantics

- **Not an event table, and the distinction is load-bearing.** Hard constraint #3 governs the append-only *event log*: encounters, actions, reviews, engagement. A live transcript grows every turn and is mutable by nature — it is a derived artifact of a session, like [`show_simulations`](./show_simulations.md). The **learning** events a scene produces are `token_encounters` written through [`POST /v2/events/heard`](../cloud-api/post-events-heard.md), and those remain append-only and immutable.
- **Appended, not rewritten.** The transcript is a head object plus one object per turn, so a save is constant-size however long the scene runs — re-uploading the whole conversation each turn cost O(turns²) bytes and lost the whole scene when one save failed. `part_count` is the ONLY record of how many parts exist (`ObjectStore` deliberately has no listing), which is why it is never lowered: a re-plan rewrites the head, and resetting the count would leave every appended turn unreadable and undeletable. Enforced with `GREATEST` in the upsert, mirrored in the in-memory store.
- **Why the transcript is not a column.** It is a few kilobytes of JSON that nothing queries or aggregates, and it grows with every turn. In a column it would ride along on every listing; as an object with a pointer, a hundred-scene list stays a hundred small rows. See [`objects.rs`](../../crates/savi-cloud/src/objects.rs) for the storage seam.
- **Keys are derived, never read from the row.** `object_key` is a column, and a column is only as trustworthy as whoever can write the table: read from the row, a row pointed at another user's `head.json` would let its owner read and delete that scene through the API. Reads try `head.json`, then the legacy `<id>.json`; deletes remove both, because a scene saved before the split and re-saved after it has both.
- **Appending is an UPDATE, never an upsert** (`Store::chat_session_append`). It used to read the row, write the turn object, then upsert the whole row back, so a DELETE landing in between was undone and the deleted scene came back.
- **A delete leaves a tombstone, and every writer checks it atomically.** Removing the row raced the writers both ways: an append could land a part after the delete had read `part_count` (both answered 200, `GET` answered 404, and the turn stayed in the bucket), and a head write in flight could recreate the scene. Now `DELETE` stamps `deleted_at_ms` and wipes `title`, `goal` and both lemma lists in **one** statement, and only then deletes objects up to the `part_count` that statement returned. The append is `UPDATE … WHERE deleted_at_ms IS NULL` and the head write is an upsert with the same `WHERE`, so each lands wholly before the stamp (its part is counted, and deleted) or wholly after it (refused with `410 scene_deleted`, and the writer removes the object it had just put). A refused append still raises `part_count` on the tombstone, so if the writer's own cleanup fails, a repeated `DELETE` finds the part. The row is kept for exactly these two reasons; it holds no text of the scene. Tombstones are excluded from the list and read as `404` on `GET`.
- **Row-level security is on, with no policies** (`0031_rls_chat_sessions_api_keys.sql`). The cloud connects as the table owner, which RLS does not apply to, so nothing it does changes. Supabase's Data API roles (`anon`, `authenticated`) see no rows and can write none, which matters because the web bundle ships the anon key.
- **Delete removes the transcript.** [`DELETE /v2/chat/sessions/{id}`](../cloud-api/delete-chat-sessions-id.md) tombstones the row, then deletes every object; a failure part-way leaves the tombstone, and repeating the `DELETE` finishes the cleanup. Deleting a scene does **not** remove the encounters it produced — the disclosure promises the transcript is deletable, not that vocabulary progress is undone.
- **A row can outlive its object** (a failed write, a manual cleanup). Reads answer `transcript: null` rather than 500, and the client reports the scene as unopenable.
- **The id is a path segment, so it is validated.** Every key is built from `chat/<user_id>/<id>`, and both halves must be 1–64 characters of `[A-Za-z0-9_-]`. Without that check an id of `../<other-user>/scene` resolves out of the caller's prefix and overwrites somebody else's transcript — a cross-tenant write, not merely a malformed key.
- **Privacy tier.** Scene transcripts are text the learner deliberately produced, stored in the cloud by design, disclosed before the first scene (`chatConsent` setting) and user-deletable. This is the second scoped exception to constraint #2's default posture, alongside the re-listen library.

## Related

- [`POST /v2/chat/sessions`](../cloud-api/post-chat-sessions.md) — the writer
- [`GET /v2/chat/sessions`](../cloud-api/get-chat-sessions.md), [`GET /v2/chat/sessions/{id}`](../cloud-api/get-chat-sessions-id.md), [`DELETE /v2/chat/sessions/{id}`](../cloud-api/delete-chat-sessions-id.md)
- [Scene practice](../learning/chat-scenes.md) — the feature
