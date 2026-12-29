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

HTTP 200 returns `{"events":[]}` when nothing matches. Otherwise the array
contains up to 100 encounters followed by up to 100 ratings. Each group
is newest first. Sort both groups together by `at` for a single timeline.

Every event has an `id`, `at` (Unix milliseconds), `kind` and nullable
`meaning`. Encounter kinds are `reply`, `echo`, `reading`, `listening`,
`lookup` and `encounter`. A `rating` event also includes `direction`,
`rating` (1–4) and nullable `sense`. Meanings and sense keys over 512 UTF-8
bytes become `null`. The response omits source identifiers, scene text and
recordings.

## Matching

The store selects the latest 100 exact surface matches and the latest 500
other encounters in that language. A different spelling such as `食べた`
qualifies only if the analyzer returns exactly one reportable lemma equal
to the term. Exact matches work without an analyzer. The handler skips
production and comprehension review encounters to avoid counting the
paired rating twice. Ratings match the lemma exactly.

See [encounters](../database/token_encounters.md) and
[word reviews](../database/review_events.md).
