# `POST /v2/events/heard`

> New here? See the [concepts primer](../README.md).

> Playback exposure for a **Drive-sourced** episode. On web / phone there's no daemon to tokenize a line from a local sidecar, so the client sends the line **text** and the cloud tokenizes it with the same savi-core analyzer the daemon runs, recording one Level-1 `TokenEncounter` per reportable token. This is what keeps passive listening feeding the word report when audio streams from the user's Drive.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/ingest.rs::post_heard`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | Yes | Episode language; normalized to its base subtag (`ja-CC` → `ja`). |
| `text` | string | Yes | The subtitle line text to tokenize. |
| `source` | string \| null | No | Provenance, e.g. `"episode:<id>:line:<n>"`. |
| `eventId` | string or null | For strict uploads | One stable ID per play. Use 1–128 ASCII letters, digits, or `-_.:`. |
| `occurredAtMs` | integer (i64) or null | With an event ID | Original time in milliseconds. At most five minutes ahead of the server clock. Legacy clients without IDs can omit it. |

```json
{ "lang": "ja", "text": "黙秘", "source": "episode:Show/Ep1:line:3", "occurredAtMs": 1718000000000 }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "lemmas": <n> }` — count from this analysis, including matches already saved. A supplied `eventId` is echoed. Unsupported languages return zero. |
| `400 Bad Request` | Invalid event ID, missing ID on the strict route or missing or future-skewed timestamp on an upload with an ID. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

## Behaviour

- Mirrors the daemon's `POST /v2/events/heard`, but tokenizes from **text** instead of resolving a sidecar line. Encounters carry the surface form (Level 1); lemmatization stays a Level-2 derivation.
- Keep one immutable ID and the original playback time in the offline queue.
  A genuine replay needs a fresh ID. Omit the ID only for legacy traffic.
- With an ID, the authenticated account, event ID and original token position
  determine the encounter ID. Filters run after position assignment.
  Duplicate inserts leave existing rows alone. Missing positions can be
  filled on retry. Repeated words in a sentence still count separately.
- Retrying an old event has no 30-day cutoff. Keep the payload unchanged.
  If the text or analyzer changes between attempts, newly introduced
  positions can add rows. The response counts the current analysis.
  It does not certify how many new rows were inserted. Duplicate protection
  lasts as long as the encounters are retained.
- Local (daemon-backed) episodes never use this — the client enqueues `heard` to the daemon, which tokenizes from its own sidecar.

## Related

- [`POST /v2/events`](./post-events.md) — the idempotent batch sync (client-UUID keyed)
- [`GET /v2/words/{lang}/report`](./get-words-lang-report.md) — where these exposures surface
- daemon `POST /v2/events/heard` — the local-episode equivalent (tokenizes from the sidecar)

## Encounter context (0.28.0)

Three optional fields let a caller say what KIND of exposure a line was:

| Field | Meaning |
| --- | --- |
| `encounterContext` | Applied to every token in `text`. Absent = `bare` — what playback exposure has always meant, and what older clients send. |
| `focusSurface` | One token to treat differently, matched case-insensitively against the analyzer's surface. |
| `focusContext` | The context for `focusSurface`. Ignored without it. |

The reviewer uses all three. Playing a card's example line posts the line with
`encounterContext: "line_incidental"` and names the card's own word as
`focusSurface` with `focusContext: "review_audio"` — so the words that merely
co-occurred are recorded as the shallow exposure they were, while the word the
learner was actually attending to is recorded as heard. Playing just the word
posts it as a one-word `text` with `review_audio`.

## Crediting a line in parts: `onlySurfaces` (SV-10)

| Field | Meaning |
| --- | --- |
| `onlySurfaces` | Optional string array. Record ONLY the tokens whose surface matches one of these (case-insensitive). Absent = every reportable token, as always. An empty array records nothing. |

Scene practice credits the learner's own sentence in two parts: words they
recalled (`chat:spoken:<scene>`) and words they copied off the screen
(`chat:echo:<scene>`). Each part used to be posted as its own `text`, the
fragments joined with spaces, so the analyzer read a sentence nobody said. In a
language without spaces that changes the analysis: `昨日、学校へ行った。` reads
`行っ` as 行く, while the rejoined `昨日 、 学校 へ 行っ た 。` reads it as 行う. Now
the client posts the WHOLE sentence once per part and names the part's words
here. The surfaces come from the gloss pass, which runs the same analyzer over
the same sentence, so they match the tokens found here.

## Android uploads across upgrades

`POST /v2/events/heard-once` uses the same handler and requires an
`eventId`. Check `capabilities.heardOnceV1` on [GET /v2/info](get-info.md).
Keep queued uploads if support is absent, the route is unavailable or the
acknowledgement carries a different ID. A rollback can happen between the
capability check and the upload. An older server may ignore the ID on
`/heard` and store a fresh play. Never use that route as a fallback for a
strict upload.

A successful strict response looks like `{"lemmas":1,"eventId":"q-123"}`.
It acknowledges processing without storing a separate receipt.
