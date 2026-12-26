# Mobile Anki evidence

Android reads AnkiDroid on explicit refresh. iOS imports a full collection
export. Neither flow marks vocabulary known or reviews cards. Physical
AnkiMobile exports and large collections remain unverified.

## Android and shared processing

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

Follow the [desktop reducer](../../crates/savi-daemon/src/anki.rs) when
selecting expression fields, highlighted or cloze targets and whole prompts.
If AnkiDroid is missing or incompatible, offer recovery instead of reporting
an empty successful read.

Sources: [AnkiDroid 2.24.1 content-provider contract](https://github.com/ankidroid/Anki-Android/blob/v2.24.1/api/src/main/java/com/ichi2/anki/FlashCardsContract.kt),
[AnkiMobile collection transfer](https://docs.ankimobile.net/collection-transfer.html),
[AnkiMobile URL schemes](https://docs.ankimobile.net/url-schemes.html),
[Anki export format choices](https://docs.ankiweb.net/exporting.html).

## iOS collection import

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

## Acceptance boundaries

Use the isolated AnkiDroid QA collection and synthetic exports. Compare card
counts, intervals and repetitions before and after repeated reads. Verify
that only reduced evidence reaches the fake cloud. Reject unsupported
files with a visible error and disabled Use action. Dismissing Files must
retain the import dialog. Test cancellation, worker timeouts, stale uploads
and account changes separately.
