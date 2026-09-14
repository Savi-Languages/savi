# Mobile Anki evidence plan

Status: Android reader and shared reduction implemented for 0.68.0. iOS export
import remains open. This does not mark any vocabulary known or review cards.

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

## Remaining plan

1. Preserve the desktop evidence rules in `crates/savi-daemon/src/anki.rs`: prefer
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
4. iOS: investigate bounded collection/deck export import. AnkiMobile's documented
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
