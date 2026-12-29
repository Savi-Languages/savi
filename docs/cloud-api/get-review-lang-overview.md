# `GET /v2/review/{lang}/overview`

> New here? See the [concepts primer](../README.md).

> Review-backlog **overview**: how many words currently need review and how their urgencies are distributed (raw histogram bins). Built for SV-22's Review page — the "how much is waiting for me, and how urgent" glance, rendered there as a smoothed distribution curve (x = urgency, y = word count). Same replay + urgency math as [`/session`](./get-review-lang-session.md), never stored.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/review_overview.rs::get_review_overview`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` (path) | string | Yes | BCP-47-ish code, e.g. `"es"`, `"ja"`. |
| `mode` (query) | string | No | `"comprehension"` (default) or `"production"`. Anything else → `400`. |
| `reviewedSinceMs` (query) | number | No | The instant "today" began, epoch ms. Omit and `reviewedSince` is absent from the response. Clamped to `now`. |

Example: `GET /v2/review/es/overview?reviewedSinceMs=1753488000000`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The overview (below). |
| `400 Bad Request` | Unknown `mode`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

```json
{
  "backlogSize": 37,
  "histogram": [
    { "binMin": 0.00, "binMax": 0.05, "count": 12 },
    { "binMin": 0.05, "binMax": 0.10, "count": 18 }
  ],
  "throughputPerDay": 18.5,
  "reviewedSince": 12,
  "generatedAt": 1753500000000
}
```

- `backlogSize` counts candidate **words** (not senses) whose weakest sense sits below the 0.9 desired-retention line.

  Note what that includes: a word enters the deck from **passive listening alone** — a bare encounter seeds a card whose one "sense" is the `UNKNOWN_SENSE` placeholder — and a card is due once retrievability crosses 0.9, which at the passive seed stability is **about twelve hours** after it was heard. So the backlog counts every content word ever heard and not re-heard since, minus proper nouns. That is deliberate (such cards are reviewable; the session generates a definition for them), but it means `backlogSize` grows with **watching**, not with work owed, and reads as thousands for an active learner. It is context, not a to-do list — the review page shows `reviewedSince` as its headline instead.
- `reviewedSince` is **distinct words graded** at or after `reviewedSinceMs`. Distinct, because relearning re-shows a lapsed word later in the same session and counting rows would inflate the one number a learner earns. Absent when the client sent no instant — "unknown", never `0`, so a client must not render "0 reviewed" from a missing field.

  **The client names the instant**, because a local day is a calendar fact and this endpoint performs no calendar arithmetic — the same contract [`gainsFrom`](./get-words-lang-distribution.md) and [`/v2/stats/engagement`](./get-stats-engagement.md) follow. A UTC day rolls over at 21:00 for a UTC-3 learner, which would file an evening session as tomorrow's work.
- `histogram` is **20 equal-width bins over a FIXED `[0, 1]` axis**, and every bin is returned including empty ones. Every tracked candidate word lands in exactly one bin — not just the backlog. Bins are raw counts; smooth client-side.
- **The x quantity is recall deficit** (`1 - retrievability` of the word's weakest sense): `0` = just reviewed, `1` = fully forgotten. **Not raw urgency**, which the bins used to span from the observed min to max.

  Two reasons. First, a self-normalizing axis cannot show progress: the curve always filled the width, so reviewing never appeared to move anything — the one thing this chart exists to show. Second, urgency is a difference of expected stabilities measured in **days**, unbounded above and scaling with card maturity, so on any fixed scale a single overdue mature word would squash every other word into the first bin.

  Deficit is bounded by construction, needs no arbitrary ceiling, and moves the right way: a reviewed word jumps to retrievability ~1, deficit ~0, hard left. It also agrees with `backlogSize` directly — a word is in the backlog exactly when some sense sits below the 0.9 line, i.e. deficit > 0.1.
- **Empty bins are emitted, not omitted**, so a client draws the curve down to zero rather than ending it mid-axis.
- `throughputPerDay` is the trailing 14-day review rate (cold-start default 20/day) — the same figure the urgency model uses for the alternate-review-time estimate.

## Related

- [`GET /v2/review/{lang}/session`](./get-review-lang-session.md) — the session this overview summarizes
- [docs/learning/review-algorithm.md](../learning/review-algorithm.md) — urgency derivation

## `throughputIsDefault` (added on the SV-22 merge)

`throughputPerDay` falls back to a cold-start constant (20/day) when there is
no review history in the trailing window — the urgency maths needs *a* number.
That made the wire ambiguous: a client could not tell "this user reviews 20 a
day" from "we had to guess".

`throughputIsDefault: true` marks the guess. A client must not present the
value as the user's own pace when it is set — the Review page renders "pace
unknown until you've reviewed" instead of a confident "~6 days to clear at
your current pace" computed from a constant.

Absent on a pre-merge cloud; treat a missing field as "unknown" and stay
silent rather than assuming it was measured.
