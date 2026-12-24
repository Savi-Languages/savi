# Native heard journal (Android, device-private SQLite)

`HeardJournal` owns `savi-heard.db`, schema version 1. This is an isolated local
outbox, not a cloud migration. Android backup remains disabled; explicit cloud-backup and device-transfer rules
exclude the journal and its WAL/SHM files. Only the
authenticated owner's records can cross the Capacitor bridge; no credentials,
raw audio or analytics are stored here.

## Tables

- `cues`: `(owner, episode)` primary key; language, JSON timed subtitle cues,
  and cache update time. At most two episode descriptors are retained globally,
  for current playback and the preloaded successor. Explicit subtitle ends are
  used; overlapping cues follow the latest-starting subtitle rule. Limits are
  10,000 cues, 2 million JSON characters and 16,000 characters per cue.
- `events`: immutable UUID primary key, owner, JSON heard-event payload, creation
  wall time. `(owner, created)` is indexed. Each completed cue is committed
  before bridge exposure. Receipts use this UUID, not an upload-time UUID.
  Payloads contain subtitle text, language, source and occurrence wall time.

## Durability and privacy

Subtitle text is private application data. The cue cache expires after
30 days. Unsent events have no age cutoff. Reads and appends keep
at most 2,500 events per owner and 5,000 device-wide, and cap UTF-8 payloads at
16 MiB by dropping oldest originals. Overflow is never re-timestamped or re-keyed. SQLite avoids rewriting an entire
JSON backlog for each subtitle. A storage failure suspends the native counter
and exposes no native ownership; foreground JS may continue its existing path.
The only new log is a reason code, without content or identities.

Reads and acknowledgements are bounded to 100 rows and filtered by owner. The
WebView first durably copies events to IndexedDB, preserving IDs and timestamps,
then acknowledges that owner's native IDs. A process loss between these steps
can resend the same ID but cannot legitimately produce a new listen. The cloud
receipt implementation must be deployed before regular builds enable this path.

Only sealed events survive process death. Unfinished cue coverage is not
checkpointed or reconstructed from saved positions; that small tail can be
lost. Cached cues allow new real playback to count after a cold resume. Genuine
replays earn new IDs. Seeks, buffering, pauses and missing sample gaps earn no
synthetic media coverage. Account switches retain the old owner's unsent events
without exposing them to the new owner.

## Release boundary

Normal Android captures locally. Cloud handoff requires `heardOnceV1`, and the
persisted queue flag pins uploads to `/v2/events/heard-once`. Older servers leave
items queued with a five-minute unsupported-route backoff; successful replies
must echo the original ID. A missing route (404, 410 or 501) leaves the
original event pending. Retrying preserves the ID and timestamp.
No production backend has been deployed by local installation. iOS, desktop
and web retain their existing producers. Signed-out accounts retain bounded
private activity; Android app-data deletion removes it. Disabling cloud upload
does not authorize deleting the user's saved records.
