# POST /v2/words/{lang}/history

Read recent evidence for a word or short phrase in the signed-in account.
Use the language code stored with the events. The handler matches `lang`
exactly. The lookup itself records no new events.

```json
{ "term": "食べる" }
```

The server trims `term` and returns HTTP 400 if it is empty, contains a
NUL character or exceeds 512 UTF-8 bytes after trimming.

## Response

HTTP 200 returns an empty `events` array when nothing matches. Otherwise the array
contains up to 100 encounters, 100 ratings and 100 line checks. Each group
is newest first. Sort all groups together by `at` for a single timeline.

`asOf` is the server time when the request began. Retain it for a
[confirmed clear](./post-words-lang-history-clear.md). `clearedThrough`
is the inclusive removal boundary or null. Apply it also to local attempts
and dated bookmarks. `firstAt` is the earliest remaining activity before
the response limit, or null. All three times are Unix milliseconds.

Every event has an `id`, `at` (Unix milliseconds) and `kind`. Encounters
and ratings have a nullable `meaning`. Encounter kinds are `reply`, `echo`, `reading`, `listening`,
`lookup` and `encounter`. A `rating` event also includes `direction`,
`rating` (1–4) and nullable `sense`. Meanings and sense keys over 512 UTF-8
bytes become `null`. A `check` includes the review `itemId`, `direction`
and `rating` (1–4). Prefer this check to an encounter with the same ID.
Ratings have their own ID space. Resolve replay from account-owned items
and the current source. The response omits scene text and recordings.

## Matching

Each request indexes up to 500 previously unseen distinct
[forms](../database/word_history_forms.md) for this account and language.
While `indexing` is true, repeat the same request and replace the previous
response to include older variants. A different spelling such as `食べた`
qualifies only if the analyzer returns exactly one reportable lemma equal
to the term. Exact matches work without an analyzer. The handler skips
production and comprehension review encounters to avoid counting the
paired rating twice. Ratings match the lemma exactly.

See [encounters](../database/token_encounters.md) and
[word reviews](../database/review_events.md).
