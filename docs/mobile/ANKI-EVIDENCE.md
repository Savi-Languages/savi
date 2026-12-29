# Anki vocabulary evidence on mobile

Status: Android provider reading is implemented in 0.68.0; iOS full-collection
export import is implemented in 0.69.0. Neither operation marks vocabulary known
or reviews cards. Physical AnkiMobile exports and large collections remain unverified.

## Implemented and checked

- Explicit Refresh invokes AnkiDroid's official provider. Automatic startup and
  reconnect use cloud status without requesting device permission. Although
  Android names the permission read/write, the plugin only calls `query`.
- Read bounds: 50,000 notes/cards and 20 MB raw fields. Card IDs are read first;
  metadata is fetched in batches of 100. Missing columns, null scheduling data,
  changed/deleted cards and oversized reads fail without uploading partial data.
- Cleaned candidate study text goes to the existing authenticated episode
  analyzer. Answers and media are not sent. Complete surface/index coverage is
  checked; raw token parts preserve the desktop reportability gate.
- Active/suspended and reviewed/new evidence follows the desktop reducer, with
  Unicode scalar ordering and 10,000-entry / 1.4 MB snapshot limits. Native reads
  and every analysis batch check account ownership before cloud work.
- Shared refresh now clears stale in-flight work on account reset, guards cloud
  JSON completion and retains the server's newer snapshot if an older PUT loses.
- Actual AnkiDroid 2.24.1 emulator acceptance: permission denial/retry passed;
  one original QA Reading note and one new card remained byte-for-byte unchanged
  across three native reads. One reduced evidence entry reached QA memory only.
  No AnkiWeb login, personal Anki grading or production evidence write occurred.
- Focused failures were reproduced before fixes; 803 shared UI tests, 43 mobile
  tests, all host typechecks and Android JVM/lint passed. A supplementary-kanji
  ordering regression was added and passed afterward. Permission UI and result
  screenshots were inspected. Large real collections are not yet accepted.

The first native fixture check failed because its analyzer expected the earlier
秩序 export, while AnkiDroid contained 雨が止んだ from Reading export acceptance.
The isolated analyzer fixture was corrected; the production analyzer was unchanged.

## Implementation requirements

1. Preserve the desktop evidence rules in
   `crates/savi-daemon/src/anki/fields.rs` and
   `crates/savi-daemon/src/anki/snapshot.rs`: prefer
   explicit expression fields, then highlighted/cloze targets and whole prompts;
   prefer active cards over suspended cards and distinguish reviewed intervals
   from new cards. Reading a collection must never review, reschedule or add cards.
2. Android: query AnkiDroid's official content provider after its explicit
   `READ_WRITE_DATABASE` permission. Use only query calls, selected note/model/card
   columns, a background worker and bounded data. Missing/incompatible AnkiDroid
   must offer a clear retry/open instruction rather than empty successful data.
3. Reuse the deployed read-only episode analyzer to gate reportable Japanese
   content (including raw component tokens), then produce the same maximum
   10,000-entry / 1.4 MB compact snapshot. Existing cloud PUT persists evidence;
   no new API/database or invented learning events are needed. Account changes
   during reads must prevent a late upload to another account. Automatic app
   startup reads only cloud status; device permission is requested on refresh.
4. iOS: use bounded full-collection export import. AnkiMobile's documented
   export flow is available; it has no documented collection-reading URL scheme.
   File freshness and collection completeness must be explicit. Do not call an
   exported historical collection a live AnkiMobile connection.
5. Test field/scheduling reduction before integration, then use only the existing
   isolated AnkiDroid QA collection and synthetic exports. Verify repetitions
   and card counts remain unchanged, then fake-cloud upload boundaries separately.

Sources: [AnkiDroid 2.24.1 content-provider contract](https://github.com/ankidroid/Anki-Android/blob/v2.24.1/api/src/main/java/com/ichi2/anki/FlashCardsContract.kt),
[AnkiMobile collection transfer](https://docs.ankimobile.net/collection-transfer.html),
[AnkiMobile URL schemes](https://docs.ankimobile.net/url-schemes.html),
[Anki export format choices](https://docs.ankiweb.net/exporting.html).

## iOS collection import — 0.69.0

Use a full `.colpkg` export selected through Files, with a local preview before
analysis/sync. Modern Anki exports contain a compressed `collection.anki21b`
plus a dummy `collection.anki2`; never silently read that placeholder. Legacy
exports use `collection.anki21` (schema 11); modern schema 18 has normalized
field-name rows. Synthetic modern and legacy exports from official Anki 26.9
have been created without touching a personal collection.

Parse in a disposable worker using existing sql.js and bounded ZIP extraction;
Zstandard decoding uses pinned MIT fzstd 0.1.1. Validate frame/window/output
bounds before decoding and reject unknown metadata/schema. Ignore media. Use
read-only SQL, collection/card/field limits and terminate the worker on cancel or
account change. Refuse partial or unsupported files instead of replacing evidence
with an empty result. A full-collection confirmation belongs in the import UI.

Treat the collection's last-change timestamp as a conservative evidence date;
copying an old file today must not make its scheduling evidence appear current.
Show that date and the export-source limitation before explicit use. Reuse the
same analyzer/reducer and stale-upload protection as Android. This is an export
snapshot, not a live AnkiMobile connection. Native Files acceptance and official
package interoperability are required; physical AnkiMobile export remains separate.

### Native evidence

iOS selected the original official-Anki modern fixture through native Files,
parsed it locally in the bundled worker, displayed one note/one card and its
collection-change date, then saved one reduced entry only to QA memory after
explicit confirmation. The fixture uses 21-day scheduling and three repetitions;
modern and legacy parser tests preserve them and leave source bytes unchanged.

Selecting the existing synthetic JSON file is rejected with a visible error and
a disabled Use action. The Files cancellation fix was also checked directly in Simulator: dismissing
the system picker retains the import dialog. Maestro coordinate/visibility
checks did not reliably reflect the system picker; direct Simulator interaction
and rendered screenshots were used to resolve this. The share-sheet Save to
Files fixture shortcut did not complete, so the synthetic package was placed
in the dedicated simulator's Files storage for acceptance. That shortcut is
not counted as verified. No personal collection or cloud evidence was modified.

Validation: 55 mobile tests, 805 shared UI tests and all host typechecks pass.
Worker cancellation/timeouts, invalid package types, compression bounds, unknown
metadata, missing scheduling, old timestamps and account changes are covered.
