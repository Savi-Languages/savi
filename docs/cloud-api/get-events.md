# `GET /v1/events?since=<seq>`

> New here? See the [concepts primer](../README.md).

> Pull the authenticated user's events stored after a cursor, ordered by the server-assigned `seq` (the monotonic cursor the cloud stamps on every stored event — see the primer).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::get_events`

## Request

Path params: None. Body: None.

Query params (`PullQuery` in `crates/savi-cloud/src/routes.rs`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `since` | integer (i64) | No (defaults to `0`) | Highest server `seq` already pulled. `0` (or absent) means from the start. Only events with `seq > since` are returned. |

Example: `GET /v1/events?since=147`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body is a `PulledEvents` page. |
| `401 Unauthorized` | Missing/invalid `Authorization: Bearer <jwt>`. Body: `{ "error": "<message>" }`. |
| `500 Internal Server Error` | Store failure. Body: `{ "error": "<message>" }`. |

`PulledEvents` (`crates/savi-core/src/sync.rs`):

| Field | Type | Notes |
| --- | --- | --- |
| `encounters` | array of `Seq<TokenEncounter>` | Encounters with `seq > since`, ordered by `seq` ascending. |
| `actions` | array of `Seq<LearningAction>` | Actions with `seq > since`, ordered by `seq` ascending. |
| `cursor` | integer (i64) | Max `seq` in this page — the client's next **per-user** `since`. Equals the requested `since` when nothing is new. |

`Seq<T>` flattens the `seq` field inline alongside the event's own fields (serde `#[serde(flatten)]`), so each element is the full event object plus a top-level `seq`:

```json
{
  "encounters": [
    {
      "seq": 148,
      "id": "f6c2…",
      "lang": "ja",
      "surface": "話した",
      "reading": null,
      "pos": null,
      "source": "ambient:Spotify",
      "occurredAtMs": 1718000000000,
      "createdAtMs": 1718000000000
    }
  ],
  "actions": [
    {
      "seq": 149,
      "id": "9a1b…",
      "kind": "marked_known",
      "lang": "ja",
      "lemma": "黙秘",
      "pos": null,
      "source": null,
      "intervalDays": null,
      "occurredAtMs": 1718000000000,
      "createdAtMs": 1718000000000
    }
  ],
  "cursor": 149
}
```

(See [`POST /v1/events`](./post-events.md) for the full `TokenEncounter` / `LearningAction` field tables.)

## Behaviour

Returns events stored **for this user** (`AuthUser.0` = the JWT `sub`) with `seq > since`, each table ordered by `seq` ascending. Pulls are per-user isolated — one user never sees another's rows.

- **Cursor advance.** `cursor` is the maximum `seq` across both returned arrays; the client persists it and passes it as the next `since`. It is **per-user** — never seed it from `PushResponse.maxSeq`, which is the global high-water mark across all users. When nothing new exists, the response arrays are empty and `cursor == since`, so the client makes no progress and no spurious work.
- **Gaps in `seq` are normal.** `seq` is a single *global* sequence (see `events_seq`), so from this user's view their `seq` values may skip numbers consumed by other users. That's expected — the cursor still captures everything, because pulls filter by `seq > since` over this user's rows only.
- **Server-assigned monotonic `seq` ordering.** The `seq` comes from the single `events_seq` sequence stamped at ingest (see `POST /v1/events`), so the stream is globally ordered across encounters and actions.
- **Overlap + UUID dedup.** The protocol tolerates a small re-pull overlap window: because every event carries a client-generated UUID and ingest is idempotent on it, a client can re-pull from a slightly earlier `since` and dedupe by `id` without double-counting. Convergence is a property of the event *set*, independent of pull order.

## Related

- [`POST /v1/events`](./post-events.md) — the push half of the sync protocol; defines the event field tables
- `../database/token_encounters.md`, `../database/learning_actions.md` — table docs (the `seq` column + `events_seq` sequence)
