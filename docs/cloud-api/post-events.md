# `POST /v1/events`

> New here? See the [concepts primer](../README.md).

> Idempotent batch ingest of source events — the two append-only streams: raw surface-token *encounters* (`TokenEncounter`) and lemma-resolved *actions* (`LearningAction`); see the primer — for the authenticated user.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::post_events`

## Request

Path params: None. Query params: None.

JSON body — an `EventBatch` (`crates/savi-core/src/sync.rs`). Both arrays are optional and default to empty, so a batch may carry only encounters, only actions, or both in one round-trip.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `encounters` | array of `TokenEncounter` | No (defaults to `[]`) | Level-1 raw surface tokens. |
| `actions` | array of `LearningAction` | No (defaults to `[]`) | Deliberate / imported, lemma-resolved evidence. |

### `TokenEncounter` object (`crates/savi-core/src/encounter.rs`)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | Client-generated UUID; the idempotency key. |
| `lang` | string | Yes | BCP-47-ish code, e.g. `"ja"`, `"es"`. |
| `surface` | string | Yes | Surface form as captured (e.g. `"話した"`). NOT lemmatized. |
| `reading` | string \| null | No | Optional analyzer hint (e.g. a JP reading); never authoritative. |
| `pos` | string \| null | No | Optional capture-time POS hint for noise filtering. |
| `source` | string \| null | No | Provenance, e.g. `"ambient:Spotify"` or `"episode:<id>:line:<n>"`. |
| `occurredAtMs` | integer (i64) | Yes | When the token was encountered (playback/heard time). |
| `createdAtMs` | integer (i64) | Yes | When the event row was created. |

### `LearningAction` object (`crates/savi-core/src/encounter.rs`)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | Client-generated UUID; the idempotency key. |
| `kind` | string enum | Yes | One of `mined`, `flagged`, `anki_seed`, `marked_known` (snake_case). |
| `lang` | string | Yes | BCP-47-ish code. |
| `lemma` | string | Yes | Dictionary form the user acted on. |
| `pos` | string \| null | No | Optional analyzer POS tag. |
| `source` | string \| null | No | Provenance, e.g. `"episode:<id>:line:<n>"` or `"anki:<deck>"`. |
| `intervalDays` | integer (i64) \| null | No | Anki card interval; only meaningful for `anki_seed`. |
| `occurredAtMs` | integer (i64) | Yes | When the evidence happened (playback / import time). |
| `createdAtMs` | integer (i64) | Yes | When the event row was created. |

```json
{
  "encounters": [
    {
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
      "id": "9a1b…",
      "kind": "anki_seed",
      "lang": "ja",
      "lemma": "黙秘",
      "pos": null,
      "source": "anki:Mining",
      "intervalDays": 30,
      "occurredAtMs": 1718000000000,
      "createdAtMs": 1718000000000
    }
  ]
}
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Batch accepted; body is a `PushResponse`. |
| `401 Unauthorized` | Missing/invalid `Authorization: Bearer <jwt>`. Body: `{ "error": "<message>" }`. |
| `500 Internal Server Error` | Store failure. Body: `{ "error": "<message>" }`. |

`PushResponse` (`crates/savi-core/src/sync.rs`):

| Field | Type | Notes |
| --- | --- | --- |
| `stored` | integer (usize) | Count of rows NEWLY stored this call (dedup-aware; replays report `0`). |
| `maxSeq` | integer (i64) | The **global** `events_seq` high-water mark — informational only (see warning). |

```json
{ "stored": 2, "maxSeq": 147 }
```

> **Do not use `maxSeq` as your `since` cursor for pulling.** `maxSeq` is the high-water mark of the *single global* `events_seq` sequence, shared across **all** users. Because other users consume `seq` values too, it can be far ahead of your own events — pulling with `since=maxSeq` would skip your own future events. To advance a pull cursor, use the per-user `cursor` returned by [`GET /v1/events`](./get-events.md). `maxSeq` is informational only.

## Behaviour

Stores the batch into the append-only event log for the authenticated user (`AuthUser.0` = the JWT `sub`). Encounters land in `token_encounters`, actions in `learning_actions`.

- **Idempotent on the client UUID.** Each event's `id` is the primary key; insertion is `ON CONFLICT (id) DO NOTHING`. Re-pushing the same UUIDs is a no-op, so `stored` only counts rows that did not already exist. This makes retries and overlapping sync windows safe.
- **Server-assigned monotonic `seq`.** Each newly stored row gets the next value of a single `events_seq` sequence shared by both tables *and all users*, so the pull stream (`GET /v1/events`) is globally ordered. `maxSeq` reflects that global sequence's current high-water mark — not a per-user value (see the warning above the JSON example).
- Events are immutable once stored; corrections are new events, never in-place mutation.

## Related

- [`GET /v1/events?since=<seq>`](./get-events.md) — the pull half of the sync protocol
- [`POST /v1/words/mark-known`](./post-words-mark-known.md) — a thin write that ingests one `marked_known` action through this same path
- `../database/token_encounters.md`, `../database/learning_actions.md` — table docs
