# `GET /v2/anki/knowledge`

> Build a compact, read-only snapshot of the learner's Anki study evidence.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>`)
- **Handler:** `crates/savi-daemon/src/http/anki_import.rs::get_anki_knowledge`

## Request

Query parameter `lang` is required. Automatic collection-wide extraction currently accepts `ja` only; other languages need a deck allowlist before this route can safely distinguish study cards from unrelated Latin-script notes.

```http
GET /v2/anki/knowledge?lang=ja
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | A timestamped snapshot was built from AnkiConnect. |
| `400 Bad Request` | The language is not Japanese or has no configured analyzer. |
| `401 Unauthorized` | Missing or invalid daemon credential. |
| `502 Bad Gateway` | AnkiConnect is unavailable, usually because Anki is closed. |

```json
{
  "lang": "ja",
  "observedAtMs": 1788998400000,
  "entries": [
    {
      "text": "黙秘",
      "method": "explicit expression",
      "intervalDays": 60,
      "suspended": false,
      "reviewed": true
    }
  ],
  "truncated": false
}
```

The daemon calls AnkiConnect v6 with `findNotes`, `notesInfo`, and `cardsInfo`. It prefers highlighted or cloze targets, then explicit expression fields, then whole card prompts. The Japanese analyzer rejects fields without reportable Japanese content. Duplicate text keeps the strongest active review evidence. The strongest entries are retained within both a 10,000-entry cap and the cloud payload limit. Collection reads are single-flight inside the daemon.

This route never changes Anki. The desktop uploads only `lang`, `observedAtMs`, and `entries` to the account-private `PUT /v2/watch-review/knowledge` endpoint. Whole sentences remain whole-sentence evidence; they are never expanded into claims that every component word is known.

## Related

When preferred prompt fields contain no reportable Japanese, the `Back` field
is considered as a final fallback for English-front production cards. Mobile
pre-filters non-Japanese answers and omits answer text when a Japanese prompt
already supplies the candidate. Neither path splits a sentence into mastery claims.

- [`GET /v2/anki/decks`](./get-anki-decks.md) — list decks for explicit seed import
- [`PUT /v2/watch-review/knowledge`](../cloud-api/put-watch-review-knowledge.md) — store the compact account snapshot
- [`POST /v2/anki/import`](./post-anki-import.md) — append seed events from a chosen deck
