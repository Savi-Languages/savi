# `GET /v2/dict/{lang}/{term}`

> JP→EN dictionary lookup for tap/hover-to-define: JMdict entries plus a lean kanji breakdown.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/dictionary.rs::get_dict`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `lang` | path | string | yes | Language code; normalized to its base subtag (`ja-CC` → `ja`). Only `ja` is embedded; others return empty results. |
| `term` | path | string | yes | A dictionary form (the player passes a token's lemma) or a surface form. URL-encode as needed. |

No query params or body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Always (empty `entries`/`kanji` for non-Japanese or no match). |

```json
{
  "lang": "ja",
  "term": "黙秘",
  "entries": [
    { "kanji": ["黙秘"], "readings": ["もくひ"], "senses": [ { "pos": ["Noun"], "glosses": ["silence", "keeping silent"] } ] }
  ],
  "kanji": [
    { "kanji": "黙", "keyword": "silent", "on": ["モク"], "kun": ["だま.る"], "meanings": ["silence"], "components": [], "story": null, "communityStory": null }
  ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `lang` | string | Normalized base language. |
| `term` | string | Echoes the requested term. |
| `entries` | array | `DictEntry[]` — `{ kanji: string[], readings: string[], senses: [{ pos: string[], glosses: string[] }] }`. Empty for non-`ja`. |
| `kanji` | array | `KanjiInfo[]` — the lean per-kanji breakdown (see `GET /v2/kanji/...` for the full view). Empty for non-`ja`. |

## Behaviour

**Read-only**, no store access. For `ja`: `dict::lookup(term)` over the embedded JMdict index; if `term` is a function word (particle/auxiliary), `dict::grammar_entry` prepends a grammar note as `entries[0]` so the grammatical role outranks any homonym. `kanji` comes from `kanji::breakdown(term)` — the lean breakdown the hover popup shows. For any other language, `entries` and `kanji` are empty so the caller falls back gracefully. The JMdict + kanji indexes are warmed at daemon startup so the first lookup is fast.

## Related

- [`GET /v2/kanji/{lang}/{term}`](get-kanji-lang-term.md) — the heavier full per-kanji breakdown with example words.
- [`README.md`](README.md) — daemon endpoint index.

The optional `metadata` object matches the cloud dictionary: JMdict commonness and newspaper frequency bands, plus explicitly unofficial per-kanji JLPT study levels. See the source/license notices in `crates/savi-study/src/data/KANJI-LEVELS-ATTRIBUTION.md`. No level is invented for a whole vocabulary word.
