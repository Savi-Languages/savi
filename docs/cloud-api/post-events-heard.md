# `POST /v2/events/heard`

> New here? See the [concepts primer](../README.md).

> Playback exposure for a **Drive-sourced** episode. On web / phone there's no daemon to tokenize a line from a local sidecar, so the client sends the line **text** and the cloud tokenizes it with the same savi-core analyzer the daemon runs, recording one Level-1 `TokenEncounter` per reportable token. This is what keeps passive listening feeding the word report when audio streams from the user's Drive.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::post_heard`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | Yes | Episode language; normalized to its base subtag (`ja-CC` → `ja`). |
| `text` | string | Yes | The subtitle line text to tokenize. |
| `source` | string \| null | No | Provenance, e.g. `"episode:<id>:line:<n>"`. |
| `occurredAtMs` | integer (i64) \| null | No | Playback time; defaults to the server clock. |

```json
{ "lang": "ja", "text": "黙秘", "source": "episode:Show/Ep1:line:3", "occurredAtMs": 1718000000000 }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "lemmas": <n> }` — count of reportable tokens ingested (0 for a language with no analyzer; not an error). |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

## Behaviour

- Mirrors the daemon's `POST /v2/events/heard`, but tokenizes from **text** instead of resolving a sidecar line. Encounters carry the surface form (Level 1); lemmatization stays a Level-2 derivation.
- **Server-generated UUIDs** (like `POST /v2/words/mark-known`), so this is *not* idempotent the way `POST /v2/events` is — the exposure stream is high-volume and approximate, matching the daemon's heard path. Clients route it through the offline queue (kind `heardText`), which drains oldest-first and removes each event only after it posts.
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

**Every play is one encounter, deliberately not deduplicated.** Hearing a word
twice is hearing it twice; massed repetition is discounted where it can be
weighed (retrievability is ~1 immediately after a play, so the stability gain
collapses), rather than thrown away at capture time where the log could never
recover it.
