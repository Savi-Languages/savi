# Reading library

Authenticated by the existing Savi Supabase JWT. All records are owned by the current user in the same Postgres database as learning events.

- `GET /v2/reading`: `{books: Summary[], capabilities: ["episode-reading-v1"]}`, newest first. Summaries contain identity/title/author/language, sentence count, optional duration, progress, version and update time. Includes optional episode `source` and a 240-character `preview` at the current passage; never returns the full document in the list.
- `POST /v2/reading`: immutable `{id: UUID,title,author,lang,sentences,chapters?,source?}`. Optional chapters `[{title,sentence}]` name ordered zero-based sentence boundaries (max 1,000); continuous audiobook playback crosses these boundaries naturally. Sentence `{text,startMs?,endMs?,words?,furigana?,sourceCue?}`; word `{text,reading?,startMs?,endMs?}`; ruby `{word,reading}`. Returns 201 and `{document,progress,version,updatedAtMs}`; retrying the same UUID/content returns 200. Different content under that UUID returns 409.
- `GET /v2/reading/{id}`: full record or 404 (including other users' records).
- `PUT /v2/reading/{id}`: `{expectedVersion,progress}`. Progress `{sentence,audioMs,finished,archived,bookmarks,audioFileId,startedAtMs?,lastReadAtMs?}`. Compare-and-swap returns updated record or 409 on conflict. Archive is reversible; no hard-delete route. Device-local audio is never uploaded through this API; an optional file ID references the user's authorized Drive.

Limits: 16 MiB request body, 50,000 sentences, 2 million text characters, 16,000 UTF-8 bytes per sentence, at most 4,000 word/ruby annotations per sentence, 7-day timing bound, 5,000 bookmarks. Timestamp pairs must be ordered, finite integral milliseconds and positive-length. Words must occur in sentence order and stay within sentence time bounds. No HTML rendering or remote URL fetching.

Progress is presentation state. Saving/importing/opening a reading never emits learning, known-word, review-rating or watch-history events. Learning actions use the existing explicit Savi review endpoints and limits.

`GET /v2/reading/{id}/evidence?offset=0&count=24` reads a bounded page (max 50) of text-preserving analyzed tokens with lemma, reading, reportable flag and known/studied/encountered/new-to-baseline/no-evidence status. Uses the existing cloud projections and fresh Anki snapshot, with the same 30-day evidence freshness and 21-day mature-card criteria as watch selection. No AI request and no learning mutation.

## Episode readings (0.70.0)

`source` is immutable provenance: `{kind:"episode", episodeKey, episodeId, captureId:null|string, showKey, showTitle, transcriptHash, sidecarHash, audioMd5:null|string, adapterVersion:1, transcriptScope:"raw-track"|"captured-only", audioCoverage:"complete"|"partial"|"none"}`. Hashes use lowercase SHA-256 (64 hex); audio uses the source MD5 (32 hex) only as a revision marker. This object contains no URLs or credentials. `sourceCue:{index,startMs,endMs}` stores original subtitle coordinates, separately from sentence times on the condensed audio. Missing sentence times mean unavailable audio alignment, never zero.

The client derives a content-addressed UUID from all immutable fields, groups snapshots by capture/language, and only attaches timing when source index, source time and text agree with the sidecar. A changed transcript or audio revision creates a new snapshot and remaps the current passage only when its text and source time still agree. Original audio is resolved through the account's existing daemon/Drive library; it is not uploaded again as an audiobook. An explicit offline download is cached under the immutable snapshot ID.

Reading start/last-read times are optional nonnegative epoch milliseconds. An old client omitting them on PUT preserves existing values. Clients must check the list capability before POST/PUT of episode readings: old servers may silently discard unknown provenance. Without the capability, keep documents/progress local and indicate pending cloud sync. New fields live in the existing JSON payloads; this feature requires no additional migration beyond the Reading foundation's `0026_reading.sql`.
Coverage alignment: evidence labels use the same ReadingKnowledge calculation as
initial episode annotation and `/v2/study/coverage`. Non-reportable grammar
(particles/auxiliaries) has null status and remains neutral in the client; it is
not unknown vocabulary. The snapshot language is required by the existing
knowledge upload contract, and matching language plus a valid 30-day observation
window is necessary for Anki evidence. No missing-history inference is added.
