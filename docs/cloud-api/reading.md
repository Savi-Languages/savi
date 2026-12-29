# Reading library

Authenticated by the existing Savi Supabase JWT. All records are owned by the current user in the same Postgres database as learning events.

- `GET /v2/reading`: `{books: Summary[], capabilities: string[]}`, newest first. Summaries contain identity/title/author/language, sentence count, optional duration, progress, version and update time. Includes optional episode `source`, device-capture `origin`, and a `preview` of at most 240 Unicode characters from the current sentence; never returns the full document text in the list.
- `POST /v2/reading`: immutable `{id: UUID,title,author,lang,sentences,chapters?,source?,origin?}`. Optional chapters `[{title,sentence}]` name ordered zero-based sentence boundaries (max 1,000); continuous audiobook playback crosses these boundaries naturally. Sentence `{text,startMs?,endMs?,words?,furigana?,sourceCue?}`; word `{text,reading?,startMs?,endMs?}`; ruby `{word,reading}`. Returns 201 and `{document,progress,version,updatedAtMs}`; retrying the same UUID/content returns 200. Different content under that UUID returns 409.
- `GET /v2/reading/{id}`: full record or 404 (including other users' records).
- `PUT /v2/reading/{id}`: `{expectedVersion,progress}`. Progress `{sentence,audioMs,finished,archived,bookmarks,audioFileId,startedAtMs?,lastReadAtMs?}`. Compare-and-swap returns updated record or 409 on conflict. Archive is reversible; no hard-delete route. Device-local audio is never uploaded through this API; an optional file ID references the user's authorized Drive.

The library advertises `compact-progress-v1` in `capabilities`.
When the document is already cached, request
`GET /v2/reading/{id}?compact=true` to reconcile a pending write or
`PUT /v2/reading/{id}?compact=true` to save progress. Both return
`{progress,version,updatedAtMs}` without the document. The PUT body,
ownership checks, and version conflict behavior are unchanged. Without
the query flag the server returns the full record. Clients also accept
a full record from an older server that ignores the flag.

Limits: 16 MiB request body, 50,000 sentences, 2 million text characters, 16,000 UTF-8 bytes per sentence, at most 4,000 word/ruby annotations per sentence, 7-day timing bound, 5,000 bookmarks. Timestamp pairs must be ordered, finite integral milliseconds and positive-length. Words must occur in sentence order and stay within sentence time bounds. No HTML rendering or remote URL fetching.

Progress is presentation state. Saving/importing/opening a reading never emits learning, known-word, review-rating or watch-history events. Learning actions use the existing explicit Savi review endpoints and limits.

`GET /v2/reading/{id}/evidence?offset=0&count=24` reads a bounded page (max 50) of text-preserving analyzed tokens with lemma, reading, reportable flag and known/studied/encountered/new-to-baseline/no-evidence status. Uses the existing cloud projections and fresh Anki snapshot, with the same 30-day evidence freshness and 21-day mature-card criteria as watch selection. No AI request and no learning mutation.

## Resolving two saved positions

For an imported book, the client compares the account, document and current
revision again before applying a selection. An interrupted save keeps the
device checkpoint and the attempted selection. Reconnect can acknowledge the
exact next version without sending the old checkpoint. A different revision
requires another comparison.

For captured transcripts, each device writes numeric progress to its own
settings rows scoped to the account and transcript revision. The position
row contains a JSON string encoding
`[timeMs, sentence, audioMs, finished, baseTimeMs]`. The final value is the
last position clock observed before the edit. It lets a reader detect when
two devices edited the same starting position offline. Older four-value
rows remain readable. Bookmark rows keep their existing per-passage clocks.
Neither row includes text, titles or audio file references. The document
upload preference remains independent of these rows.

## Episode readings (0.70.0)

`source` is immutable provenance: `{kind:"episode", episodeKey, episodeId, captureId:null|string, showKey, showTitle, transcriptHash, sidecarHash, audioMd5:null|string, adapterVersion:1, transcriptScope:"raw-track"|"captured-only", audioCoverage:"complete"|"partial"|"none"}`. Hashes use lowercase SHA-256 (64 hex); audio uses the source MD5 (32 hex) only as a revision marker. This object contains no URLs or credentials. `sourceCue:{index,startMs,endMs}` stores original subtitle coordinates, separately from sentence times on the condensed audio. Missing sentence times mean unavailable audio alignment, never zero.

The client derives a content-addressed UUID from all immutable fields, groups snapshots by capture/language, and only attaches timing when source index, source time and text agree with the sidecar. A changed transcript or audio revision creates a new snapshot and remaps the current passage only when its text and source time still agree. Original audio is resolved through the account's existing daemon/Drive library; it is not uploaded again as an audiobook. An explicit offline download is cached under the immutable snapshot ID.

Reading start/last-read times are optional nonnegative epoch milliseconds. An old client omitting them on PUT preserves existing values. Clients must check the list capability before POST/PUT of episode readings: old servers may silently discard unknown provenance. Without the capability, keep documents/progress local and indicate pending cloud sync. New fields live in the existing JSON payloads; this feature requires no additional migration beyond the Reading foundation's `0034_reading_documents.sql`.
Coverage alignment: evidence labels use the same ReadingKnowledge calculation as
initial episode annotation and `/v2/study/coverage`. Non-reportable grammar
(particles/auxiliaries) has null status and remains neutral in the client; it is
not unknown vocabulary. The snapshot language is required by the existing
knowledge upload contract, and matching language plus a valid 30-day observation
window is necessary for Anki evidence. No missing-history inference is added.

## Captured transcript metadata and rollout

The collection advertises `episode-reading-v1` and `device-capture-reading-v1`.
Clients must check the corresponding capability before sending captured text:
older servers may silently omit unknown fields. Missing capability keeps the
reading and its progress pending on the device. Ordinary book imports do not
require these capabilities.

Episode documents may have immutable `source`:

```json
{
  "kind": "episode",
  "episodeKey": "capture:ja",
  "episodeId": "Show/Episode",
  "captureId": "capture",
  "showKey": "netflix:1",
  "showTitle": "Show",
  "transcriptHash": "<64 lowercase hex characters>",
  "sidecarHash": "<64 lowercase hex characters>",
  "audioMd5": null,
  "adapterVersion": 1,
  "transcriptScope": "raw-track",
  "audioCoverage": "partial"
}
```

`transcriptScope` is `raw-track` or `captured-only`; `audioCoverage` is
`complete`, `partial`, or `none`. Episode/show keys and titles are nonempty,
at most 2,048 UTF-8 bytes. `captureId` is null or at most 512 UTF-8 bytes;
`audioMd5` is null or 32 lowercase hex characters. Both SHA-256 hashes are
64 lowercase hex characters. Each sentence may preserve `sourceCue` as
`{index,startMs,endMs}` with a nonnegative cue index and the same bounded,
positive-length timing rules as other timestamp pairs. Cue identity is
independent of the reading sentence index.

Device recordings use immutable `origin: "device-capture"`; other origin
values are rejected. This marker is preserved in full records and summaries,
including after progress updates. It does not imply episode/show provenance.

Savi clients hold episode and device-capture readings locally when transcript
sync consent is off or unavailable. This client gate is checked again after
capability discovery and before writes. Device-local audio is never uploaded
by these routes. Existing documents from older clients that omitted all capture
metadata cannot be reliably classified after the fact; this change does not
retroactively delete or relabel cloud records.

`startedAtMs` and `lastReadAtMs` are optional nonnegative safe-integer Unix
milliseconds. An older client omitting them in a progress update preserves
the saved values. They are presentation state and do not emit learning events.
