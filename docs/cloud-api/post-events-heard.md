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
| `occurredAtMs` | integer (i64) \| null | With `eventId` | Immutable playback time, at most 30 days old and five minutes ahead. Without an ID it defaults to the server clock. |
| `eventId` | string \| null | No | Immutable ID for one listen, unique across every device/install on the account; 1–128 ASCII letters, digits, `-_.:`. Prefer a UUID. Persist before sending and reuse on retries; generate a new ID for each genuine listen. Never use a per-device counter or reset IDs on reinstall. |

```json
{ "lang": "ja", "text": "黙秘", "source": "episode:Show/Ep1:line:3", "occurredAtMs": 1718000000000 }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "lemmas": <n> }` — count of reportable tokens ingested (0 for a language with no analyzer; not an error). |
| `200 OK` with `eventId` | `{ "lemmas": <original-n>, "eventId": "<id>" }`. An unexpired retry returns the original count, not the number of newly inserted rows or a fresh analysis. |
| `200 OK` with `expired: true` | Terminal discard: `{ "lemmas": 0, "eventId": "<id>", "expired": true }`; no new exposure or receipt is written. |
| `400 Bad Request` | Invalid event ID, missing ID-bound timestamp, timestamp over five minutes ahead, or malformed JSON syntax. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `409 Conflict` | This account already used the event ID with different request content. Nothing is changed. |
| `422 Unprocessable Entity` | JSON with missing required fields, wrong field types, or invalid enum values, rejected by the JSON extractor. |
| `500 Internal Server Error` | Store failure. |

## Behaviour

- Mirrors the daemon's `POST /v2/events/heard`, but tokenizes from **text** instead of resolving a sidecar line. Encounters carry the surface form (Level 1); lemmatization stays a Level-2 derivation.
- Without `eventId` (including explicit null), legacy behavior is unchanged: fresh server-generated token UUIDs on each call. These calls are not retry-idempotent.
- With `eventId`, a [per-account receipt](../database/heard_event_receipts.md) and the entire token batch commit in one transaction. Only the transaction that inserts the unique receipt may insert tokens. Concurrent losers return the winner's result. A crash before commit leaves neither; a lost response after commit safely retries.
- Analysis precedes the atomic claim, avoiding an extra pre-check query. A retry may be re-analyzed, but the receipt always returns the original count and prevents new writes, even if analysis now differs or originally yielded zero tokens. Explicit reprocessing is not a retry.
- Request identity is SHA-256 of a versioned, ordered JSON tuple: `heard-request-v1`, authenticated user ID, normalized base language, exact text, nullable source, nullable playback timestamp, defaulted encounter context, lowercased nullable focus surface, nullable focus context. JSON key order and omitted/null optional fields do not matter. Never change this fingerprint contract without preserving old receipts. Including the user avoids cross-account hash equality, but the fingerprint remains sensitive metadata, not anonymization.
- Client requirement: reuse a durable ID and unchanged payload on retry. On 409, retain the conflicting event for diagnosis; do not mint a replacement ID or silently discard it. The companion offline-queue implementation remains in PR #72, not in this backend-only extraction. Existing clients without IDs retain legacy behavior.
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

**Every genuine play is a separate event; network retries are not plays.** Hearing a word
twice is hearing it twice; massed repetition is discounted where it can be
weighed (retrievability is ~1 immediately after a play, so the stability gain
collapses), rather than thrown away at capture time where the log could never
recover it.

## Rollout and compatibility (backend extraction from PR #72)

Deploy the migration and server through a user-merged PR and the repository
workflow before relying on receipt support. Older servers ignore `eventId` and
do not echo it; sending the field alone is not proof of deduplication. Existing
clients still work with the new server. A future durable native word journal
must verify `heardOnceV1` and persist `/v2/events/heard-once` routing before treating an upload as retry-safe; this change
does not enable that producer. Retries already accepted by an older server
cannot be retroactively deduplicated.

The additive table can remain if application code is rolled back. Such a
rollback loses receipt-aware handling, so disable any producer that depends on
it first. Do not delete receipts during rollback or enable a shared-database PR
preview as a substitute for local migration testing.

## Bounded retries (SV-55 review follow-up)

ID-bearing requests require `occurredAtMs`: missing or more than five minutes
in the future returns 400; more than 30 days old returns **200 `{lemmas:0,eventId,expired:true}`**. Both
original uploads and retries obey this window. A producer must drop expired
activity without creating another ID or advancing its timestamp. The native
producer hands the same immutable timestamp through the account-scoped offline
queue; the companion client removes locally expired events and honors the server
expired response without blocking later activity. Malformed/conflicting events remain for
repair. No pre-check query runs before the atomic receipt claim.

Receipt cleanup is eligible after 90 days and removes only bookkeeping.
An old queued payload therefore cannot become a new listen after collection.
This intentional bounded-offline policy drops listening activity queued beyond
30 days; deliberate learning actions and engagement-session retries are not
affected. Older clients already remove successful uploads, so expiration cannot block
later activity on those clients either.

Retention rollback must preserve the server age gate, or disable **all**
ID-bearing heard producers before rolling back below it. Once any receipts
have been collected, an old handler without the age gate cannot safely accept
old originals again. Retaining whatever receipts remain is not sufficient.

Cleanup defaults off and runs only with `SAVI_HEARD_RECEIPT_GC=1`. The merged-main
deployment workflow sets it to 1; tagged previews explicitly set 0. Preview
startup migrations would still touch the shared database, so this PR must not
receive a backend preview against production without separate migration
authorization. Tests use loopback Postgres only.

Verified rollout state (October 11): production has no `heard_event_receipts`
table, so no deployed receipt fingerprints require a missing-timestamp
compatibility path. Current Player, Review and native journal producers all
supply the original wall-clock time. Malformed queued payloads must be retained
for repair, never silently assigned a new time or stripped of their event ID.
