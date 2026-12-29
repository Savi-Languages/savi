# GET /v2/stats/personal

Read a summary for the signed-in account and one language. The client
chooses the local day's boundaries and sends Unix milliseconds.

```http
GET /v2/stats/personal?lang=ja&fromMs=0&toMs=86400000
```

The server lowercases the base language subtag, so `ja-JP` becomes `ja`.
It must contain 2–8 ASCII letters. `fromMs` is inclusive and nonnegative.
`toMs` is exclusive. A missing or invalid language, a nonpositive window
or a window longer than 27 hours returns HTTP 400.

## Response

```json
{
  "lang": "ja",
  "fromMs": 0,
  "toMs": 86400000,
  "measuredMs": 900000,
  "known": 125,
  "saved": 3,
  "due": 1
}
```

Only `measuredMs` depends on the window. It sums engaged milliseconds for
sessions that started in the window, excluding `import:netflix:` estimates.

- `known` counts lemmas in the Known bucket. It is `null` when the language
  has no analyzer.
- `saved` counts saved items in the current language's review list. This
  list filters out covered vocabulary, so the count can differ from the
  [saved-items view](./get-watch-review.md#saved-items).
- `due` counts scheduled episode reviews due at the server's current time,
  excluding dismissed items and those marked `already_known`.

An item can be both saved and due. The response contains aggregate values
only. See [engagement](./get-stats-engagement.md) for time by activity.
