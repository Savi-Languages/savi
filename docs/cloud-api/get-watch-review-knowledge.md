# GET /v2/watch-review/knowledge

Return metadata for the signed-in account's latest Anki evidence snapshot. The response does not include study text or individual entries.

## Query

- `lang` — learning-language code, such as `ja`

## Response

When a snapshot exists:

```json
{
  "available": true,
  "lang": "ja",
  "observedAtMs": 1788999570390,
  "entries": 2237
}
```

When no snapshot exists, `available` is `false` and the timestamp and count are omitted. Authentication is required, and one account cannot read another account's status.

The desktop uses this metadata to keep the last successful Anki sync visible after restart or when AnkiConnect is temporarily unavailable.
