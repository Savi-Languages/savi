# `GET /v2/review/{lang}/overview`

> New here? See the [concepts primer](../README.md).

> Review-backlog **overview**: how many words currently need review and how their urgencies are distributed (raw histogram bins). Built for SV-22's Review page — the "how much is waiting for me, and how urgent" glance, rendered there as a smoothed distribution curve (x = urgency, y = word count). Same replay + urgency math as [`/session`](./get-review-lang-session.md), never stored.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::get_review_overview`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` (path) | string | Yes | BCP-47-ish code, e.g. `"es"`, `"ja"`. |
| `mode` (query) | string | No | `"comprehension"` (default) or `"production"`. Anything else → `400`. |

Example: `GET /v2/review/es/overview`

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
    { "urgencyMin": 0.0, "urgencyMax": 0.4, "count": 12 },
    { "urgencyMin": 0.4, "urgencyMax": 0.8, "count": 18 }
  ],
  "throughputPerDay": 18.5,
  "generatedAt": 1753500000000
}
```

- `backlogSize` counts candidate **words** (not senses) whose weakest sense sits below the 0.9 desired-retention line.
- `histogram` is **20 equal-width bins** over the full candidate urgency range (every tracked candidate word lands in exactly one bin — not just the backlog). Bins are raw; smooth client-side (SV-22 plans a KDE-style curve).
- `throughputPerDay` is the trailing 14-day review rate (cold-start default 20/day) — the same figure the urgency model uses for the alternate-review-time estimate.

## Related

- [`GET /v2/review/{lang}/session`](./get-review-lang-session.md) — the session this overview summarizes
- [docs/review-algorithm.md](../review-algorithm.md) — urgency derivation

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
