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
| `eventId` | string \| null | No | Immutable ID for one listen, unique across every device/install on the account; 1–128 ASCII letters, digits, `-_.:`. Prefer a UUID. Persist before sending and reuse on retries; generate a new ID for each genuine listen. Never use a per-device counter or reset IDs on reinstall. |

```json
{ "lang": "ja", "text": "黙秘", "source": "episode:Show/Ep1:line:3", "occurredAtMs": 1718000000000 }
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "lemmas": <n> }` — count of reportable tokens ingested (0 for a language with no analyzer; not an error). |
| `200 OK` with `eventId` | `{ "lemmas": <original-n>, "eventId": "<id>" }`. A retry returns the original count, not the number of newly inserted rows or a fresh analysis. |
| `400 Bad Request` | Empty, oversized, or invalid-character event ID, or malformed JSON syntax. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `409 Conflict` | This account already used the event ID with different request content. Nothing is changed. |
| `422 Unprocessable Entity` | JSON with missing required fields, wrong field types, or invalid enum values, rejected by the JSON extractor. |
| `500 Internal Server Error` | Store failure. |

## Behaviour

- Mirrors the daemon's `POST /v2/events/heard`, but tokenizes from **text** instead of resolving a sidecar line. Encounters carry the surface form (Level 1); lemmatization stays a Level-2 derivation.
- Without `eventId` (including explicit null), legacy behavior is unchanged: fresh server-generated token UUIDs on each call. These calls are not retry-idempotent.
- With `eventId`, a [per-account receipt](../database/heard_event_receipts.md) and the entire token batch commit in one transaction. Only the transaction that inserts the unique receipt may insert tokens. Concurrent losers return the winner's result. A crash before commit leaves neither; a lost response after commit safely retries.
- Receipt lookup precedes analysis. An analyzer upgrade does not re-tokenize a completed event, even if it originally yielded zero tokens. Explicit reprocessing is not a retry.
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
must verify server support before treating an upload as retry-safe; this change
does not enable that producer. Retries already accepted by an older server
cannot be retroactively deduplicated.

The additive table can remain if application code is rolled back. Such a
rollback loses receipt-aware handling, so disable any producer that depends on
it first. Do not delete receipts during rollback or enable a shared-database PR
preview as a substitute for local migration testing.
