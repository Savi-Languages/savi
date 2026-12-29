# `POST /v2/events/session`

> Record one finished block of actively-engaged learning time (SV-21). The browser extension posts these as its engagement clock closes each block.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>`) or the pinned owner's Supabase JWT
- **Handler:** `crates/savi-daemon/src/http/learning_events.rs::post_events_session`

## Request

JSON body (camelCase):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | string | **yes** | Client-generated UUID. Required — unlike `heard`/`watched`, which mint ids server-side. See Behaviour. |
| `kind` | string enum | yes | `flashcard` \| `watch` \| `relisten` \| `listen` \| `ambient`. Unknown values are a `400`. |
| `lang` | string | yes | BCP-47-ish; normalized to its base. |
| `source` | string \| null | no | `watch:<episodeId>` etc. — the *method* axis. |
| `engagedMs` | integer | yes | **Accrued** engaged time, not the wall span. |
| `startedAtMs` | integer | yes | Epoch ms (UTC) of the first accrual. |
| `endedAtMs` | integer | yes | Epoch ms (UTC) of the last accrual. |
| `tzOffsetMin` | integer | no (default `0`) | Device UTC offset in **minutes east of UTC** at capture time. Supply it — it cannot be reconstructed later. |
| `speakingMs` | integer | no | **SV-30 measured WPM.** Overlap-merged ms of actual speech (subtitle cues) played during this block — distinct from `engagedMs`, which also credits pauses. Send both speech fields or neither; a lone half is dropped by `sanitize`. |
| `spokenTokenCount` | integer | no | Raw whitespace tokens of that speech (the show-simulation WPM convention). |
| `glossMode` | string | no | `"bare"` \| `"glossed"` — the session's gloss environment. Unknown values degrade to absent (never a `400`, never stored). |

```json
{
  "id": "3d70a1c2-…",
  "kind": "watch",
  "lang": "es",
  "source": "watch:netflix:80209013",
  "engagedMs": 300000,
  "startedAtMs": 1753189200000,
  "endedAtMs": 1753189520000,
  "tzOffsetMin": -180
}
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Accepted. `stored` says whether a row was actually kept. |
| `400 Bad Request` | Blank `id` or unknown `kind`. |
| `401 Unauthorized` | Missing/wrong credential. |
| `500 Internal Server Error` | Store error. |

```json
{ "ok": true, "stored": true, "engagedMs": 300000 }
```

`engagedMs` echoes the value **after** clamping, so a client can see what was actually credited.

## Behaviour

Validates, clamps, and writes one `engagement_sessions` row into the outbox. The engagement clock itself lives client-side — only the page can observe playback state, tab visibility, window focus, and user interaction — so this route deliberately does no timing of its own.

- **The client owns the `id`.** A session carries minutes of credit, so a retry after a dropped response must land on the *same* row; `INSERT OR IGNORE` then makes the retry free. That is why this route requires an id where the other write routes generate one.
- **Clamped, never rejected** (`EngagementSession::sanitize`). The row is already in the client's hands and the daemon outbox retries until acked, so a `4xx` on a merely *odd* value would wedge that queue forever. `engagedMs` is capped at 5 minutes and at the wall span (5 s of grace for drift between the monotonic accrual clock and the wall stamps); a `startedAtMs` more than 24 h in the future is pulled back to now; `tzOffsetMin` is clamped to ±14 h. A row left with no positive credit returns `200` with `"stored": false` — accepted so the client stops retrying, but nothing is kept. The two genuine *client bugs* — a blank id, an unknown kind — are `400`, because retrying those can never succeed.
- **A backward clock step keeps its credit.** If `endedAtMs < startedAtMs`, the wall stamps are incoherent but `engagedMs` came from a monotonic clock, so the duration is kept and the span rebuilt from it.
- **Capture heartbeat.** A `watch:<episodeId>` source touches the matching open capture session, exactly as [`POST /v2/events/watched`](post-events-watched.md) does. This matters most in the case watched-lines cannot cover: a long pause spent studying a single line emits no new lines, so without this the orphan sweep could auto-finish a capture the user is actively working through.
- **No calendar arithmetic.** Instants are stored verbatim as epoch ms. Day cutoffs happen in the client — see the [primer](../README.md).

## Related

- [`engagement_sessions`](../database/engagement_sessions.md) — the table
- [`POST /v2/events/watched`](post-events-watched.md) — the companion per-line exposure write
- [`GET /v2/outbox`](get-outbox.md) — where these rows drain to the cloud
- [`GET /v2/stats/engagement`](../cloud-api/get-stats-engagement.md) — the Level-2 read
- [`README.md`](README.md) — daemon endpoint index
