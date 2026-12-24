# POST /v2/reading

Imports a document into the signed-in account. Send `Authorization: Bearer <jwt>` and the document as an `application/json` body. Generate the UUID once and reuse it for retries.

```json
{
  "id": "9181ca64-b032-44f6-85bc-bfaaa8008e3e",
  "title": "Rain",
  "lang": "ja",
  "sentences": [{"text": "雨です。"}]
}
```

`author` defaults to an empty string. A document can include chapters and episode provenance. Sentences can carry timing, words, furigana and the original subtitle cue. Supply 1–50,000 sentences with up to 2,000,000 characters of sentence text in total.

The first import returns `201` with the [document record](./get-reading-id.md). Repeating the same import returns `200` with the current progress. Reusing the UUID for different content returns `409`. Invalid document values return `400`, a missing or invalid token returns `401`, and an oversized body returns `413`.
