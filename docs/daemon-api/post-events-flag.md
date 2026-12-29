# `POST /v2/events/flag`

> Flag a line as not-understood: fan out a `flagged` Level-2 `LearningAction` for each non-Known lemma in the line.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/learning_events.rs::post_flag`

## Request

JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `episodeId` | string | yes | Library id of the episode. |
| `lineId` | number | yes | The subtitle line's `index` to flag. |

```json
{ "episodeId": "Show/Ep1", "lineId": 12 }
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Flag actions written (possibly zero, if every lemma was already Known). |
| `400 Bad Request` | `episodeId` invalid, or no analyzer for the language. |
| `404 Not Found` | Sidecar missing, or `lineId` not in the episode. |
| `500 Internal Server Error` | Corrupt sidecar or store error. |

```json
{
  "flagged": [
    { "lemma": "黙秘", "reading": "モクヒ", "bucket": "new" },
    { "lemma": "承認", "reading": "ショウニン", "bucket": null }
  ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `flagged` | array | One entry per lemma that got a `flagged` action (Known lemmas omitted). |
| `flagged[].lemma` | string | Dictionary form. |
| `flagged[].reading` | string \| null | Analyzer reading. |
| `flagged[].bucket` | `"new"` \| `"word_box"` \| null | The lemma's bucket BEFORE this flag; null = never seen (`Known` never appears — those are filtered out). |

## Behaviour

**Level 2 (write).** Loads the line, lemmatizes it with the analyzer, and computes every lemma's prior bucket in ONE `vocab::buckets` pass over the user's history (so the Known shield needs no per-token DB round-trip). For each reportable lemma whose prior bucket is NOT `Known`, inserts a `LearningAction::flagged(lang, lemma, source)` with `source = "episode:<episodeId>:line:<lineId>"`; lemmas already `Known` are skipped — flagging a line must not demote words the user already knows. Actions are append-only/immutable with client UUIDs. The whole pass runs under one store lock.

## Related

- [`POST /v2/events/heard`](post-events-heard.md) — passive exposure (does NOT filter Known).
- [`POST /v2/words/mark-known`](post-words-mark-known.md) — the inverse action (mark a lemma Known).
- [`GET /v2/words/{lang}/report`](../cloud-api/get-words-lang-report.md) — read projection these actions feed.
- [`../database/`](../database/) — `learning_actions` storage.
- [`README.md`](README.md) — daemon endpoint index.
