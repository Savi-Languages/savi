# POST /v2/review/card

Builds a Japanese word card for a subtitle or Reading sentence. Send `Authorization: Bearer <jwt>` and an `application/json` body. Supply a stable `episodeId`, the full `lineText` and the selected `term`. Optional `context` holds the preceding lines in order. `lang` defaults to `ja`.

```json
{
  "episodeId": "lesson-12",
  "lineText": "雨が降っています。",
  "term": "雨",
  "context": ["傘を持っていこう。"],
  "enrich": true
}
```

By default the server returns the account's saved card for that context, or prepares a dictionary card. Set `enrich` to `true` to generate and save examples and an explanation when there is no saved card. Supply `instructions` with `enrich` to revise the card. An explicit empty instruction string requests a revision with the default teaching preferences.

`promptOnly` previews the prompt without generating or saving, even when `enrich` is true. Use `defaultPrompt` with `promptOnly` to bypass a saved card and preview the default. The full `prompt` is read-only. The response includes rendered `html`, `source` (`"savi"`), `enriched`, `media` (an empty object), `prompt`, `instructions` and `promptStatus` (`prepared` or `sent`).

Limits are 1,000 bytes for `episodeId`, 12,000 for `lineText`, 500 for `term`, 8,000 for `instructions`, and 20 context lines of up to 4,000 bytes each. Invalid values or a full prompt override return `400`. A missing or invalid token returns `401`. Concurrent revisions can return `409`. Reopen the saved card before retrying the edit. Generation can return `502` for an unusable model response or `503` when the AI service is unavailable.
`lang` defaults to `ja` for legacy callers. Explicit non-Japanese requests are rejected before dictionary lookup, cache reads, or AI work. Clients also reject unsupported rich-card languages locally.
