# POST /v2/targets/mine

Collect a target from an acknowledged, actually played subtitle line. The
daemon requires a verified JWT for its pinned owner and matches the request
account to that owner. A LAN token alone returns 403. Embedded mining also
requires an owner-attributed outbox. The caller checks cloud eligibility
before submitting the request. The daemon validates the owner locally.

- **Handler:** `crates/savi-daemon/src/target_mining.rs::mine_target`

Body fields are `account`, `episodeId`, `tmdb`, `lineStartMs`, `occurredAtMs`,
`lang`, `lineText`, `surface`, `lemma`, optional `reading`, `gloss`,
`imageBase64`, `exportToAnki` and the decision fields `eligible` and
`autoMineToAnki`. The episode ID is the platform ID. The cue start and heard
time must match the recorded encounter. The daemon also checks the analyzer's
surface and lemma. Bad input returns 400. Owner mismatches return 403. Missing
heard evidence, an analyzer mismatch or an unavailable embedded owner outbox
returns 409.

Fetch `/v2/targets/check` for the account, show and language. Verify the
returned account, set `eligible` from exact lemma membership and copy
`autoMineToAnki`. Both routes use the lowercase base language (for example,
`ES_mx` becomes `es`), with a 16-byte input limit. Extension callers require
90% actual forward, audible primary-track playback. Seeks, pauses and
translation tracks do not count.

Keep the original cue and heard time when retrying. An incomplete decision
returns 409 for a new mine. An existing mine returns its saved result and
leaves `ankiPending` true if export was requested and it has no recorded note.
A complete negative decision skips a new mine with
`{ok:true, skipped:"known-or-suppressed"}`. A complete negative decision or
disabled export opt-in stops the current export retry and retains the
artifact and any recorded note.

Durable UUIDv5 identity uses the tuple
`[savi-target-v1, account, lang, episodeId, lineStartMs, lemma]`. The artifact
and Mined action are committed atomically to SQLite. Replays reuse them.
The action keeps the original heard time so later knowledge evidence wins.
The ordinary outbox feeds Review. Existing Review context can resolve the
recorded watch source to its captured line and audio.

Local artifacts keep the sentence, gloss, optional JPEG frame and an audio
clip matched by original cue start and text. Unavailable or protected media
gives a text-only card. Optional Anki export uses those artifacts.

A completed mine returns `{ok:true, created, noteId, ankiPending, hadAudio,
hadImage}`. Export requires `exportToAnki`, `autoMineToAnki` and `eligible`.
The `savi` deck and model use a stable tag and first-field identity with
duplicate prevention. Lost addNote replies are reconciled by tag. An export
failure returns `ankiPending:true` so a retry can finish the note without
another learning action. Exports serialize independently of capture.
Each Anki call has a 15-second timeout.
