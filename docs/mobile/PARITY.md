# Desktop to native parity audit

Baseline: `6286555e`, September 14. This replaces the narrower install/login
acceptance plan. A shared screen existing in source is not proof its phone
actions or backend work. Each missing behavior needs regression and rendered
Android/iOS acceptance. Reading changes are coordinated with its existing task.

## Work plan

1. Restore synced-episode learning: annotation, furigana, colors, dictionary,
   flagging, synthesis and recap. Reuse the desktop analyzer and cloud knowledge.
   Add authenticated read-only `POST /v2/study/episode` for bounded transcript
   analysis; no schema changes or learning events during analysis. Flagging uses
   the existing idempotent events API. Keep desktop routes compatible.
2. Add visible native downloads/removal and refresh changed Drive content.
   Downloads must remain account scoped and explicitly removable without
   deleting originals. Check revision metadata, failed downloads and offline use.
3. Audit and restore settings, native document/export flows, player controls,
   media/target/review actions and accessible touch equivalents.
4. Resolve local-resource features individually: takes, recap export, Anki,
   capture and Reading alignment. A missing resource is not feature parity;
   document exactly what must be supplied or connected, without dummy success.
5. Run isolated full-feature fixtures on both native platforms, then authorized
   live checks without fabricated learning. Rebuild/install, update PR and
   record any deployment/hardware blockers separately.

## iOS recording implementation — 0.73.0

An iOS ReplayKit extension and a local capture store are implemented. The app and
extension use separate, account-scoped normal/QA App Groups, one-time consent,
streaming mono PCM conversion, ten-minute parts, a four-hour cap and exclusive
file locks. Starting Savi playback revokes capture; sign-out still revokes it if
a full disk prevents writing replacement control metadata. Seventeen Swift tests
cover this storage/conversion behavior, including a separate process killed while
holding a recording lock. Four mobile regressions cover local iOS media reads,
Android compatibility, truncated WAVs and cancellation.

Native QA has verified original audio conversion into four parts, persistence
after app restart, local transcript preview and native picker cancellation/retry. Cross-app capture on a physical iPhone is **not yet verified**:
the existing signing profiles lack App Groups. The normal simulator app explains
that cross-app recording needs a physical device. See [iOS capture](IOS-CAPTURE.md).

## Stats source names — 0.72.1

The learning-time view now derives show and episode names from the same current
library as Re-listen, including Drive and native saved copies. Previously it only
queried the desktop daemon and left phones with raw IDs. Labels update as the
library arrives or changes; unavailable source metadata retains readable fallback
labels. Three previously failing regressions cover these paths. All 823 shared UI
tests pass. The frequency-chart message no longer incorrectly says only Spanish
is supported; Japanese has no shipped frequency list on either host.

## Continuous Android capture — 0.72.0

Android recordings now continue for up to four hours in numbered ten-minute
parts under one session. Each part stays within the native transcription limit.
Boundaries retain every accepted sample; a failure opening a later file preserves
completed parts. Existing single-file recordings remain readable. Native QA uses
accelerated ten-second parts, real MediaProjection consent, original audio,
background recording, Stop, process restart and local transcript review.
No HTTP endpoint, schema or production history changes. Automatic transcription
of an entire recording and iOS cross-app capture remain open; this milestone does
not claim either behavior or a physical four-hour endurance test.

## Download deletion — 0.71.1

Deleting a Drive episode also removes its native files and saved index after
Drive confirms deletion. A failed Drive deletion keeps the downloaded copy
available; desktop retains its local-first order to prevent re-upload. Every
asynchronous stage checks the account. When the saved revision is older, cloud
actions resolve the currently listed twin by capture ID while local removal uses
the saved file IDs. Regression tests cover these paths, and native fixture
acceptance on both platforms covers failure, retained-file verification, retry
and absence after process restart. Normal 0.71.1 installation and source
`380861e6` are recorded in QA.md.

## Drive preservation — 0.71.0

Mobile now maintains a durable per-account index after downloading audio,
sidecar and any synced recap. Both library views merge these saved copies even
when Drive sync is disabled or its token is unavailable. A saved copy keeps its
exact revision; remove it and download again to replace it with a newer Drive
revision. Upgrading older installations recovers persistent audio/sidecar pairs
from that same account's last online manifest. Temporary file failures hide
unavailable rows without erasing the index. Downloads and removals are serialized
per owner; account changes reject late operations.

The shared Drive dialog offers native Download & disconnect. Its inventory must
come from a fresh Drive listing. Each saved file is read through the native
streaming MD5 bridge, compared with Drive's content checksum, and its sidecar
must parse before publication. Disconnect only follows successful verification
of the whole selected inventory. Missing checksums, interrupted downloads,
corruption and account changes leave the connection available. This uses existing
HTTP endpoints and does not add database structures. Desktop restore remains on
the daemon; neither mobile platform contacts localhost.

70 mobile and 814 shared UI tests pass, including previously failing persistence,
concurrent removal, incomplete/corrupt files, malformed transcripts, saved recaps,
disabled-sync library, inventory error, and late-account-disconnect regressions.
The separate native QA fixture exercises real files, hashes and playback with
an original bundled recording and a simulated Drive broker/transfer source.
It must not be described as a production Google disconnect or a full-vault
transfer test. Claude CLI critique was unavailable after a 55-second timeout.

Checksum contract: [Google Drive files reference](https://developers.google.com/workspace/drive/api/reference/rest/v3/files).
MD5 here checks transport integrity against Drive, not hostile-content identity.

## Current implementation milestone

Version 0.62.0 adds native downloads/removal, revision-aware caching, shared cloud
transcript analysis, furigana/colors/dictionary/flagging, synthesis and local
recap assembly, native speech, SRS original-audio clips, touch replay, remote
sentence controls/metadata, and native JSON sharing. Consent restore failures
now have a retry state. These replace the initial missing implementations below;
the inventory deliberately retains the baseline to show what changed.

Current evidence: 752 shared UI tests, 24 native TypeScript tests, all host type
checks, 5 cloud analysis integration tests, 5 daemon synthesis tests, Android
JUnit/lint, and both native builds pass. Actual native reading/intensive/theme,
recap generation/playback, installed-voice speech and line controls pass on both
platforms. Native iOS Reading export saved a valid 9,538-byte JSON through Files.
Android SRS comprehension/production/grade/summary passes with isolated fixtures.
Broader native action acceptance and live cross-device Reading are still active.

Production Reading and dictionary authenticated reads returned 200 on the
September 14 e6dba3bf deployment, performed by the separately authorized Reading
task. After explicit approval, `/v2/study/episode` deployed in revision
`savi-cloud-mobile-d5a601c0`. Authenticated Reading/dictionary/analysis returned
200 on the tagged revision and normal domain; the real four-line excerpt was
preserved exactly. No full parity claim.

Version 0.63.0 adds native Anki deck exports with dictionary meaning, source
context and optional original audio. iOS exported packages pass official Anki
import and duplicate checks; Android shared them to AnkiDroid and confirmed an
actual note import. Phones now display already-synced cloud Anki evidence.
Refreshing evidence from a device-local Anki collection remains separate.

Version 0.64.0 adds actual native Whisper transcription for imported audio,
verified model download, cancellation/account guards, and an editable local
preview before explicit Reading save. Native iOS/Android inference and
import/preview/save passed with original fixtures. Tiny only, 15-minute/20 MB
limits; forced alignment, other model sizes, capture and raw-take rebuild are
still incomplete. See [local transcription](LOCAL-TRANSCRIPTION.md).

Version 0.65.0 integrates the optional full offline Japanese dictionary and
longest-expression matching. Installation, new compound lookup, exact-token
fallback, restart persistence and removal pass on both native platforms with
online dictionary access disabled. The data is public JMdict; personal study
caches remain separate. Long settings retain their close action while scrolling.

Version 0.66.0 adds exact character/phrase selection and native occurrence
highlighting. Both platforms pass. The declared iOS minimum now matches the
bundled Whisper binary at 16.4.

Version 0.67.0 adds Android playback capture with explicit OS consent, private
bounded recordings, Stop controls and separate local transcript review. It also
integrates Reading replay/sleep shortcuts and library audio availability. See
[capture](CAPTURE.md) for evidence and source/platform limits. iOS capture, long
continuous capture/transcription, forced alignment, other speech models, raw-
take transfer/edit/rebuild, mobile Anki evidence refresh and remaining native
feature-matrix acceptance are still open.

Version 0.68.0 adds explicit Android AnkiDroid evidence refresh through its
read-only provider queries, shared Japanese analysis and compact snapshot sync.
The isolated native permission/read/reduction flow passed without changing cards.
It also integrates Reading alignment-job recovery and immediately visible kanji.
iOS collection evidence import and the other platform/resource gaps above remain
open. See [Anki evidence](ANKI-EVIDENCE.md).

Version 0.69.0 adds iOS full-collection Anki evidence import with native Files,
local modern/legacy package parsing, evidence-date preview and explicit use.
The native isolated import passed; physical AnkiMobile export remains unverified.
iOS SRS comprehension and production also pass native fixture acceptance.
Native CSV selection, full 54-minute runtime import and repeat-preview duplicate
detection now pass on both platforms using isolated history.
Version 0.70.0 adds all four native speech model families with separate verified
weights and resource guards. Each model passed original English inference on
both platforms; Turbo cancellation and its iOS Reading import/save/playback pass.
Japanese Small inference passes on both platforms. Normal 0.70 apps are installed
with authenticated libraries preserved; the development IPA signature passes.
Capture, long transcription, forced alignment, raw takes and the remaining
native action matrix are still active work.

## Baseline inventory

| Desktop capability / source | Native state at audit | Required acceptance |
|---|---|---|
| Email login, sign out, refresh, consent / AuthGate | Shared; login/restart verified | Offline expiry and account switch |
| Shows, episodes, posters, language filter / RelistenPage, EpisodeList | Shared Drive library | Refresh and changed recordings |
| Unsynced local recordings / showLibrary | Not available | Requires original source transfer/access |
| Download and remove offline copy / EpisodeList | Missing for native Drive | Persistent files, visible state, removal |
| Episode deletion / EpisodeList | Shared Drive trash | Isolated confirmation/recovery |
| Play, pause, resume, seek, rate / PlayerView | Native verified | Full touch and remote-control suite |
| Condensed playback, line replay, repeat, sleep / PlayerView | Shared/native | Each control and background boundary |
| Transcript furigana / PlayerView | Hidden on synced episodes | Same analyzer, exact surface text |
| Knowledge colors / PlayerView | Hidden on synced episodes | Same account buckets |
| Dictionary taps / PlayerView | Disabled on synced episodes | Definition, dismiss, race/error states |
| Flag line / PlayerView | Silent no-op on synced episodes | Durable idempotent cloud actions |
| Synthesis, coverage, new words, word box, mark known | Hidden on synced episodes | Same pure projection, no exposure on read |
| Build/play/rebuild recap / SynthesisView | Daemon only | Synced existing recap and native clip reel |
| Takes: preview, reorder, enable, rebuild, delete | Raw takes not synced | Original take access and real rebuild |
| Prepare targets, target controls / TargetWordsPanel | Shared | Live contract + native rendered flow |
| Immersion scene search/listen/watch/explore | Shared | All actions, missing source and native audio |
| Watching Review selection, known, remembered, discovery | Shared, partly verified | Complete isolated action matrix |
| Rich cards, dictionary, pitch, RTK, screenshot, unknowns | Shared, partly verified | Backend deployment + all native actions |
| Teaching preferences, explicit AI, regenerate | Shared, verified fixtures | Real backend availability |
| SRS review queue, answer/rate/directions | Shared | Complete native fixture flow |
| Media TV/movie search, subtitles, simulation | Shared | Picker, search and error flows |
| Netflix CSV, match, preview, runtime, dedupe | Android picker verified | iOS picker and full synthetic import |
| Reading library, imports, edit, audio, study, export | Separate parity work | Integrate and verify both devices |
| Reading local alignment/transcription | Desktop runtime only | Reading task owns implementation |
| Stats time, sources, coverage, word list, details | Shared | All tabs, filters and navigation |
| Learning language, gloss threshold, condensed playback | Shared | Saved and restored controls |
| Deliberate-practice apps setting | Unnecessarily hidden | Roaming setting editable on phone |
| Drive connect, sync preference, disconnect, restore | Shared; local restore needs daemon | OAuth and source-specific recovery |
| API key settings | Shared | Native keyboard/masking/error states |
| Sync now, queue counts, retry | Shared | Offline/account isolation |
| Anki knowledge refresh, card export | Local AnkiConnect only | Real connected computer or mobile export |
| Desktop ambient/capture and extension integration | No equivalent host | OS/source limits and source transfer |
| Show window, tray, quit, launch lifecycle | Desktop shell specifics | Mobile app lifecycle/back controls |

## Evidence and boundaries

Cloud remains the authoritative learning store. Shared analysis must not add
exposures, run AI or mutate history. Native downloads are disposable copies.
The existing no-merge/no-production-deploy boundary is unchanged; prepare a
concrete rollout only after code and tests are reviewable.

The old blanket claim that Android cannot capture other apps is inaccurate:
[Android playback capture](https://developer.android.com/media/platform/av-capture)
requires a user-approved MediaProjection session and a source that permits
capture. This cannot promise parity for every streaming source. Apple ReplayKit
also needs its own platform-specific assessment. These constraints do not
justify omitting portable learning features.
