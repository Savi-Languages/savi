# `GET /v2/episodes/{id}/annotated`

> Return the episode's subtitle lines tokenized, with per-token furigana readings and learning bucket — the furigana overlay + word-status coloring source.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/annotations.rs::get_annotated`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | Library id (flat stem or `Show/Ep`); must pass `valid_id`. |

No query params or body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Lines tokenized and annotated. |
| `400 Bad Request` | `id` invalid, or no analyzer registered for the episode's language (player falls back to plain text). |
| `404 Not Found` | Sidecar missing. |
| `500 Internal Server Error` | Corrupt sidecar, store error, or the annotate task panicked. |

Body shape:

```json
{
  "lang": "ja",
  "lines": [
    {
      "index": 0,
      "tokens": [
        { "text": "容疑者", "reading": "ようぎしゃ", "lemma": "容疑者", "bucket": "new" },
        { "text": "は" }
      ]
    }
  ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `lang` | string | Normalized base language. |
| `lines` | array | One `{ index, tokens }` per subtitle line. |
| `lines[].index` | number | Subtitle line index (from the sidecar). |
| `lines[].tokens[].text` | string | Surface token text; tokens concatenate back to the line. |
| `lines[].tokens[].reading` | string | Furigana reading. Omitted when absent. |
| `lines[].tokens[].lemma` | string | Dictionary form. Omitted when absent. |
| `lines[].tokens[].bucket` | `"new"` \| `"word_box"` \| `"known"` | Per-lemma learning bucket. Omitted when the lemma is untracked. |

## Behaviour

Level-2 read projection, run off the request thread (`spawn_blocking`). Tokenizes every line first via `annotate_line` + `dict::merge_compounds` (merges over-split compounds like 理事 + 長 → 理事長) with NO store lock held during the lindera work. Then takes the store lock once, computes every lemma's bucket up front with `vocab::buckets`, drops the lock, and resolves each token's `bucket` as a plain HashMap read. Read-only; emits no events. `bucket` reflects the user's full prior history, so the coloring updates as they mine/flag/mark-known elsewhere.

## Related

- [`GET /v2/episodes/{id}/synthesis`](get-episodes-id-synthesis.md) — episode-level new/word-box rollup.
- [`GET /v2/episodes/{id}`](get-episodes-id.md) — the raw (un-tokenized) sidecar.
- [`README.md`](README.md) — daemon endpoint index.

Since 0.57, compound tokens may include `parts: [{text, lemma?, reading?}]`, the original raw analyzer components. Their surfaces concatenate to the merged token. Target highlighting applies to the exact component surface while the existing whole-word dictionary button and furigana remain intact. This aligns target lemmas with profiles and heard evidence.
