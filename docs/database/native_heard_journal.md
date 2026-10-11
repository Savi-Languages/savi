# Native heard journal (Android, device-private SQLite)

`HeardJournal` owns `savi-heard.db`, schema version 1. This is an isolated local
outbox, not a cloud migration. Android backup remains disabled. Only the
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

Subtitle text is private application data. The cue cache is evictable; unsent
events are not. There is no automatic event expiry, so an extended offline
backlog consumes disk until syncing succeeds. SQLite avoids rewriting an entire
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

Version 0.77.11 enables this producer only in the isolated Android QA package.
Regular Android, iOS, desktop and web retain their existing word producers.
QA-package tests do not satisfy normal-package release acceptance. Enablement
requires merged/deployed receipt support, normal-source reconciliation, physical
device acceptance and a subsequent reviewed gate change. Rollback by disabling
the producer; preserve the database and immutable unsent events.
