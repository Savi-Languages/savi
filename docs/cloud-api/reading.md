# Reading library

Authenticated by the existing Savi Supabase JWT. All records are owned by the current user in the same Postgres database as learning events.

- `GET /v2/reading`: `{books: Summary[], capabilities: string[]}`, newest first. Summaries contain identity/title/author/language, sentence count, optional duration, progress, version and update time. Includes optional episode `source`, device-capture `origin`, and a `preview` of at most 240 Unicode characters from the current sentence; never returns the full document text in the list.
- `POST /v2/reading`: immutable `{id: UUID,title,author,lang,sentences,chapters?,source?,origin?}`. Optional chapters `[{title,sentence}]` name ordered zero-based sentence boundaries (max 1,000); continuous audiobook playback crosses these boundaries naturally. Sentence `{text,startMs?,endMs?,words?,furigana?,sourceCue?}`; word `{text,reading?,startMs?,endMs?}`; ruby `{word,reading}`. Returns 201 and `{document,progress,version,updatedAtMs}`; retrying the same UUID/content returns 200. Different content under that UUID returns 409.
- `GET /v2/reading/{id}`: full record or 404 (including other users' records).
- `PUT /v2/reading/{id}`: `{expectedVersion,progress}`. Progress `{sentence,audioMs,finished,archived,bookmarks,audioFileId,startedAtMs?,lastReadAtMs?}`. Compare-and-swap returns updated record or 409 on conflict. Archive is reversible; no hard-delete route. Device-local audio is never uploaded through this API; an optional file ID references the user's authorized Drive.

Limits: 16 MiB request body, 50,000 sentences, 2 million text characters, 16,000 UTF-8 bytes per sentence, at most 4,000 word/ruby annotations per sentence, 7-day timing bound, 5,000 bookmarks. Timestamp pairs must be ordered, finite integral milliseconds and positive-length. Words must occur in sentence order and stay within sentence time bounds. No HTML rendering or remote URL fetching.

Progress is presentation state. Saving/importing/opening a reading never emits learning, known-word, review-rating or watch-history events. Learning actions use the existing explicit Savi review endpoints and limits.

`GET /v2/reading/{id}/evidence?offset=0&count=24` reads a bounded page (max 50) of text-preserving analyzed tokens with lemma, reading, reportable flag and known/studied/encountered/new-to-baseline/no-evidence status. Uses the existing cloud projections and fresh Anki snapshot, with the same 30-day evidence freshness and 21-day mature-card criteria as watch selection. No AI request and no learning mutation.

Coverage alignment: evidence labels use the same ReadingKnowledge calculation as
initial episode annotation and `/v2/study/coverage`. Non-reportable grammar
(particles/auxiliaries) has null status and remains neutral in the client; it is
not unknown vocabulary. The snapshot language is required by the existing
knowledge upload contract, and matching language plus a valid 30-day observation
window is necessary for Anki evidence. No missing-history inference is added.
