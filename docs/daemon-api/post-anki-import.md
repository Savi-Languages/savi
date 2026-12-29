# `POST /v2/anki/import`

> Seed known-word events from an existing Anki deck (the AnkiConnect read-side bridge).

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/anki_import.rs::post_anki_import`

## Request

Path params: None. Query params: None.

JSON body (`AnkiImportBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | Yes | Language of the deck; an analyzer must be registered for it (else `400`) to lemmatize the word field. |
| `deck` | string | Yes | Deck name to import (quoted in the AnkiConnect query; subdecks via `::` are supported). |
| `wordField` | string | Yes | The note field holding the word/sentence to seed from. |
| `seedAllWords` | boolean | No (defaults `false`) | When `true`, seed every content word in the field (sentence-mining decks), not just the first. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ report, inserted }`. |
| `400 Bad Request` | No analyzer registered for `lang`. |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Anki task join / store insert failure. |
| `502 Bad Gateway` | AnkiConnect unreachable / errored (`{ "error": "AnkiConnect: <message>" }`). |

| Field | Type | Notes |
| --- | --- | --- |
| `report` | object | Per-run seeding accounting (`savi_core::anki::ImportReport`). Fields below. |
| `inserted` | integer | Count of seed events **newly** inserted into the local store (a re-import of an unchanged deck inserts 0 — idempotent on the event UUID). May be < `report.imported` when some lemmas were already seeded. |

`report` fields (all `usize`, camelCase):

| Field | Notes |
| --- | --- |
| `totalNotes` | Notes returned by `notesInfo` for the deck (the denominator). |
| `imported` | Seed events emitted = unique lemmas that survived cleaning + dedup. In `seedAllWords` mode this counts lemma-events, so one note can contribute several. |
| `skippedEmpty` | Notes whose `wordField` was missing or cleaned down to nothing (HTML/ruby/`[sound:]`/paren-reading stripping left it empty). |
| `skippedSentence` | Strict mode: notes whose cleaned field looks like a full sentence (a sentence-ending mark anywhere, or > 12 chars) — skipped rather than seeded as a bogus lemma. In `seedAllWords` mode: notes that yielded no content words. |
| `deduped` | Notes folded into another note's event because they lemmatized to the same word; the highest card interval was kept. |

Invariant (strict mode only): `totalNotes == imported + skippedEmpty + skippedSentence + deduped`. It does **not** hold under `seedAllWords`, where `imported` counts lemma-events (one note → many).

```json
{
  "report": {
    "totalNotes": 1240,
    "imported": 1118,
    "skippedEmpty": 14,
    "skippedSentence": 73,
    "deduped": 35
  },
  "inserted": 1118
}
```

## Behaviour

`anki_client::fetch_deck` runs off the request thread (`spawn_blocking`): `findNotes` → `notesInfo` → `cardsInfo` (chunked at 500), pulling the deck's notes and their cards in ANY deck (knowledge anywhere counts). The handler then builds an `ImportSpec`, lemmatizes the word field through the language's analyzer, and `savi_core::anki::build_seed_events` produces `anki_seed` `LearningAction`s (carrying the card interval where present). `apply_seed` inserts them into the local event store under the store lock. Events are append-only and idempotent on client UUID, so re-importing the same deck doesn't duplicate. AnkiConnect failures map to `502`.

## Related

- [`GET /v2/anki/decks`](./get-anki-decks.md) — pick the deck to import
- [`POST /v2/anki/mine`](./post-anki-mine.md) — the write-side reverse (line → Anki note)
- `../database/learning_actions.md` — `anki_seed` actions land here
