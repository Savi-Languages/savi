# `POST /v2/events`

> New here? See the [concepts primer](../README.md).

> Idempotent batch ingest of source events — the four append-only streams: raw surface-token *encounters* (`TokenEncounter`), lemma-resolved *actions* (`LearningAction`), engaged-time *sessions* (`EngagementSession`, SV-21), and reviewer *ratings* (`ReviewEvent`, SV-20); see the primer — for the authenticated user.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::post_events`

## Request

Path params: None. Query params: None.

JSON body — an `EventBatch` (`crates/savi-core/src/sync.rs`). Every array is optional and defaults to empty, so a batch may carry any combination of the four streams in one round-trip.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `encounters` | array of `TokenEncounter` | No (defaults to `[]`) | Level-1 raw surface tokens. |
| `actions` | array of `LearningAction` | No (defaults to `[]`) | Deliberate / imported, lemma-resolved evidence. |
| `sessions` | array of `EngagementSession` | No (defaults to `[]`) | Blocks of actively-engaged time (SV-21). |
| `reviews` | array of `ReviewEvent` | No (defaults to `[]`) | Reviewer ratings (SV-20). Each is usually accompanied by a paired `review_comprehension`/`review_production` encounter in the same batch. |

The server reserves the `savi.heard.v1:` ID prefix for
[playback events](post-events-heard.md). A client batch with a reserved
ID in any stream receives HTTP 400 before any rows are written.

Unknown fields are ignored and every array defaults, so the four streams version independently: a newer client talking to an older cloud has its extra array dropped rather than the whole batch rejected.

### `TokenEncounter` object (`crates/savi-core/src/encounter.rs`)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | Client-generated UUID; the idempotency key. |
| `lang` | string | Yes | BCP-47-ish code, e.g. `"ja"`, `"es"`. |
| `surface` | string | Yes | Surface form as captured (e.g. `"話した"`). NOT lemmatized. |
| `reading` | string \| null | No | Optional analyzer hint (e.g. a JP reading); never authoritative. |
| `pos` | string \| null | No | Optional capture-time POS hint for noise filtering. |
| `source` | string \| null | No | Provenance, e.g. `"ambient:Spotify"` or `"episode:<id>:line:<n>"`. |
| `encounterContext` | string enum | No (defaults `"bare"`) | `bare` \| `glossed` \| `hover_glossed` \| `review_comprehension` \| `review_production` (snake_case values). |
| `gloss` | string \| null | No | SV-20: the translation label that was on screen for this token (glossed/hover/review contexts). `null` for bare encounters and pre-SV-20 history. |
| `hoverDwellMs` | number \| null | No | How long the revealed hover label stayed on screen (ms) — the longest single continuous reveal, not the sum. Only meaningful for `hover_glossed`. Absent/`null` means **no qualifying dwell is claimed**: pre-2026-08 history, a client too old to measure it, or a reveal the user mined from. Level 2 folds a dwell past `HOVER_LAPSE_MIN_DWELL_MS` (1000) as a partial "Again" and leaves everything else on the older reinforcement treatment. |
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

### `EngagementSession` object (`crates/savi-core/src/engagement.rs`)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | Client-generated UUID; the idempotency key. |
| `kind` | string enum | Yes | One of `flashcard`, `watch`, `relisten`, `listen`, `ambient` (snake_case). Encodes **processing depth** — see the primer. |
| `lang` | string | Yes | BCP-47-ish code. |
| `source` | string \| null | No | The orthogonal *method* axis: `"watch:<episodeId>"`, `"relisten:<episodeId>"`, `"flashcard:<sessionId>"`, `"ambient:<bundleId>"`. |
| `engagedMs` | integer (i64) | Yes | **Accrued** engaged time, not the wall span. Clamped server-side; see Behaviour. |
| `startedAtMs` | integer (i64) | Yes | Epoch ms (UTC) of the first accrual — the attribution anchor. |
| `endedAtMs` | integer (i64) | Yes | Epoch ms (UTC) of the last accrual. |
| `tzOffsetMin` | integer (i32) | No (defaults to `0`) | The device's UTC offset in **minutes east of UTC** at capture time (`-new Date().getTimezoneOffset()`; `-180` in Buenos Aires). Lets a client attribute a session to the local day it actually happened on, so relocating never re-buckets history. |
| `speakingMs` | integer (i64) | No | **SV-30 measured WPM.** Overlap-merged ms of actual speech the user was exposed to in the block (subtitle-cue merge, or Whisper/VAD speech time for ambient). Both-or-neither with `spokenTokenCount` — `sanitize` drops a lone half and clamps to `engagedMs`. |
| `spokenTokenCount` | integer (i64) | No | Raw whitespace tokens of that speech. Measured WPM = tokens ÷ (`speakingMs`/60000). |
| `glossMode` | string | No | `"bare"` \| `"glossed"` — the session's gloss environment. Unknown values parse (never fail the batch) and are normalized to absent before storage. |

### `ReviewEvent` object (`crates/savi-core/src/review.rs`)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | Yes | Client-generated UUID; the idempotency key. |
| `lang` | string | Yes | BCP-47-ish code. |
| `lemma` | string | Yes | Dictionary form reviewed. |
| `senseKey` | string | Yes | Normalized gloss label keying the sense pair (`normalize_sense_key`). |
| `gloss` | string | Yes | The label exactly as shown on the card. |
| `direction` | string enum | Yes | `comprehension` \| `production`. |
| `rating` | integer | Yes | FSRS grade: 1=Again, 2=Hard, 3=Good, 4=Easy. |
| `occurredAtMs` | integer (i64) | Yes | When the user rated. |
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
  ],
  "sessions": [
    {
      "id": "3d70…",
      "kind": "listen",
      "lang": "es",
      "source": "watch:netflix:80209013",
      "engagedMs": 300000,
      "startedAtMs": 1718000000000,
      "endedAtMs": 1718000320000,
      "tzOffsetMin": -180,
      "createdAtMs": 1718000320000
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

> `maxSeq` is **informational only** — the global high-water mark of the shared `events_seq` sequence. Sync is push-only, so it is not a cursor and clients do not persist it (there is no pull).

## Behaviour

Stores the batch into the append-only event log for the authenticated user (`AuthUser.0` = the JWT `sub`). Encounters land in `token_encounters`, actions in `learning_actions`, sessions in `engagement_sessions`, reviews in `review_events`. This is the **whole** sync protocol — push-only; clients read derived state from `GET /v2/words/{lang}/report`, `GET /v2/stats/engagement`, and `GET /v2/review/{lang}/overview`, never by pulling events.

- **Idempotent on the client UUID.** Each event's `id` is the primary key; insertion is `ON CONFLICT (id) DO NOTHING`. Re-pushing the same UUIDs is a no-op, so `stored` only counts rows that did not already exist. This makes retries safe — a client that crashes between push and ack re-pushes harmlessly.
- **Server-assigned monotonic `seq`.** Each newly stored row gets the next value of a single `events_seq` sequence shared by both tables *and all users*, ordering ingest. `maxSeq` reflects that sequence's current global high-water mark — not a per-user value.
- Events are immutable once stored; corrections are new events, never in-place mutation.
- **Sessions are clamped, never rejected** (`EngagementSession::sanitize`). Each row carries minutes of credit, so a buggy client could distort every downstream stat — but refusing a row would wedge the daemon's outbox, which retries until acked. So: `engagedMs` is capped at 5 minutes and at the wall span (with a 5 s grace for drift between the monotonic accrual clock and the wall stamps); a session whose `startedAtMs` is more than 24 h in the future is pulled back to now; `tzOffsetMin` is clamped to ±14 h; and a row left with no positive credit is dropped silently but still counted as stored, so the client acks it and moves on.
- **A backward clock step keeps its credit.** If `endedAtMs < startedAtMs` the wall stamps are incoherent, but `engagedMs` accrues from a *monotonic* clock and is still trustworthy — so the duration is kept and the span is rebuilt as `startedAtMs + engagedMs` rather than discarding real learning time.
- **No calendar arithmetic happens here.** Instants are stored verbatim as epoch ms; day cutoffs are the client's job (see the primer).

## `reviews[].selection` (SV-23)

Optional. `"urgency"` | `"exploration"` — how the reviewer surfaced the card,
copied from the session card's `exploration` flag. Omitted by older clients, and
stored as `NULL`, which reads as *unknown provenance* rather than as `urgency`.
See [`review_events`](../database/review_events.md) for why it is recorded
rather than derived.

## Related

- [`POST /v2/words/mark-known`](./post-words-mark-known.md) — a thin write that ingests one `marked_known` action through this same path
- [`GET /v2/review/{lang}/session`](./get-review-lang-session.md) — the read side of the `reviews` stream
- `../database/token_encounters.md`, `../database/learning_actions.md`, `../database/review_events.md` — table docs

Target feedback uses the existing `actions` array: `target_accepted`, `target_dismissed_known`, `target_dismissed_not_this`. See [learning_actions](../database/learning_actions.md#target-feedback-52). No extra sync stream or mutation is involved.
