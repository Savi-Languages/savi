# `POST /v2/words/mark-known`

> Mark a lemma as known: write a `marked_known` Level-2 `LearningAction`, shielding it from reports.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/learning_events.rs::post_mark_known`

## Request

JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | yes | Language code the lemma belongs to (e.g. `ja`). Used verbatim as the action's `lang` — not normalized in the handler. |
| `lemma` | string | yes | Dictionary form the user tapped "I know this" on. |

```json
{ "lang": "ja", "lemma": "続ける" }
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Action written. |
| `500 Internal Server Error` | Store error. |

```json
{ "ok": true }
```

## Behaviour

**Level 2 (write).** Inserts a single `LearningAction::marked_known(lang, lemma)` via `EventStore::insert_action` under the store lock. `marked_known` is `Known`-evidence: the latest explicit evidence wins, so this shields the lemma from exposure counting and excludes it from `new`/`word_box` in every report — until a LATER `flagged`/`mined` action re-demotes it. Append-only and immutable with a client-generated UUID; corrections are new events, never mutations. No validation beyond JSON deserialization; the endpoint trusts the caller's `lang`/`lemma`.

## Related

- [`POST /v2/events/flag`](post-events-flag.md) — the demoting counterpart (write not-known evidence).
- [`GET /v2/words/{lang}/report`](../cloud-api/get-words-lang-report.md) — the report this action removes the lemma from.
- [`GET /v2/episodes/{id}/synthesis`](get-episodes-id-synthesis.md) — the "I know this" dismiss is read off this report.
- [`../database/`](../database/) — `learning_actions` storage.
- [`README.md`](README.md) — daemon endpoint index.
