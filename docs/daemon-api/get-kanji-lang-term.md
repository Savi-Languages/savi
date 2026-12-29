# `GET /v2/kanji/{lang}/{term}`

> Full per-kanji breakdown for one word: KANJIDIC readings/meanings, RTK keyword + components + mnemonic stories, plus example compound words.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/dictionary.rs::get_kanji`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `lang` | path | string | yes | Language code; normalized to base subtag. Only `ja` is embedded; others return an empty `kanji` array. |
| `term` | path | string | yes | The word whose kanji to break down (each CJK char in it). URL-encode as needed. |

No query params or body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Always (empty `kanji` for non-Japanese). |
| `500 Internal Server Error` | The blocking breakdown task panicked. |

```json
{
  "lang": "ja",
  "term": "承認",
  "kanji": [
    {
      "kanji": "承",
      "keyword": "consent",
      "on": ["ショウ"],
      "kun": ["うけたまわ.る"],
      "meanings": ["acquiesce", "hear", "agree to"],
      "components": ["hand", "seal"],
      "story": "…RTK mnemonic…",
      "communityStory": null,
      "examples": [ { "word": "承認", "reading": "しょうにん", "gloss": "approval" } ]
    }
  ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `lang` | string | Normalized base language. |
| `term` | string | Echoes the requested term. |
| `kanji` | array | One `KanjiFullView` per kanji in `term`. Empty for non-`ja`. |

Each `KanjiFullView` flattens a `KanjiInfo` (`kanji`, `keyword`, `on[]`, `kun[]`, `meanings[]`, `components[]`, `story`, `communityStory`) plus:

| Field | Type | Notes |
| --- | --- | --- |
| `examples` | array | Up to 6 `KanjiExample` (`{ word, reading, gloss }`) — compound words containing the kanji. `gloss` is the first English gloss, empty if none. |

## Behaviour

**Read-only**, no store access. Non-`ja` short-circuits to `{ lang, term, kanji: [] }`. For `ja`, runs off the request thread (`spawn_blocking`) because the example scan (`dict::words_with_kanji`, 6 per kanji) is heavier than a hover lookup: `kanji::breakdown(term)` yields one `KanjiInfo` per character, and each is enriched with example compounds. This is the tap-panel endpoint; the lean kanji on the hover popup comes from `GET /v2/dict/...` instead.

## Related

- [`GET /v2/dict/{lang}/{term}`](get-dict-lang-term.md) — dictionary entries + the lean kanji breakdown.
- [`README.md`](README.md) — daemon endpoint index.
