# Reading library

Authenticated by the existing Savi Supabase JWT. All records are owned by the current user in the same Postgres database as learning events.

- `GET /v2/reading`: `{books: Summary[], capabilities: ["episode-reading-v1"]}`, newest first. Summaries contain identity/title/author/language, sentence count, optional duration, progress, version and update time, optional episode source, and a preview of at most 240 characters from the current passage. It does not return full documents in the list.
- `POST /v2/reading`: immutable `{id: UUID,title,author,lang,sentences,chapters?,source?}`. Optional chapters `[{title,sentence}]` name ordered zero-based sentence boundaries (max 1,000); continuous audiobook playback crosses these boundaries naturally. Sentence `{text,startMs?,endMs?,words?,furigana?,sourceCue?}`; word `{text,reading?,startMs?,endMs?}`; ruby `{word,reading}`. Returns 201 and `{document,progress,version,updatedAtMs}`; retrying the same UUID/content returns 200. Different content under that UUID returns 409.
- `GET /v2/reading/{id}`: full record or 404 (including other users' records).
- `PUT /v2/reading/{id}`: `{expectedVersion,progress}`. Progress `{sentence,audioMs,finished,archived,bookmarks,audioFileId,startedAtMs?,lastReadAtMs?}`. This PUT replaces the complete progress object (clients send all established progress fields); it is not a partial patch. Compare-and-swap returns the updated record or 409 on conflict. Archive is reversible; no hard-delete route. Device-local audio is never uploaded through this API; an optional file ID references the user's authorized Drive.

Limits: 16 MiB request body, 50,000 sentences, 2 million text characters, 16,000 UTF-8 bytes per sentence, at most 4,000 word/ruby annotations per sentence, 7-day timing bound, 5,000 bookmarks. Timestamp pairs must be ordered, finite integral milliseconds and positive-length. Words must occur in sentence order and stay within sentence time bounds. No HTML rendering or remote URL fetching.

Progress is presentation state. Saving/importing/opening a reading never emits learning, known-word, review-rating or watch-history events. Learning actions use the existing explicit Savi review endpoints and limits.

`GET /v2/reading/{id}/evidence?offset=0&count=24` reads a bounded page (max 50) of text-preserving analyzed tokens with lemma, reading, reportable flag and known/studied/encountered/new-to-baseline/no-evidence status. Uses the existing cloud projections and fresh Anki snapshot, with the same 30-day evidence freshness and 21-day mature-card criteria as watch selection. No AI request and no learning mutation.

## Captured show compatibility

The optional immutable `source` contains `kind: "episode"`, `episodeKey`, `episodeId`, optional `captureId`, `showKey`, `showTitle`, SHA-256 `transcriptHash` and `sidecarHash`, optional MD5 `audioMd5`, `adapterVersion: 1`, `transcriptScope` (`raw-track` or `captured-only`), and `audioCoverage` (`complete`, `partial`, or `none`). `sourceCue: {index,startMs,endMs}` preserves each original subtitle cue independently from condensed-audio sentence timing. Hashes are lowercase hexadecimal. Identity strings are bounded; unknown source versions and invalid cues are rejected.

Clients must check `episode-reading-v1` before uploading a show-derived document. Without it, they keep the complete record locally instead of sending it to a server that could discard unknown fields. Existing books can omit all new fields. `startedAtMs` and `lastReadAtMs` are optional nonnegative JavaScript-safe integer milliseconds; updates from older clients that omit them retain their previous values.
