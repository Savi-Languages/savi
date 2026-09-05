# Netflix and target words integration test

Branch `codex/netflix-targets-test` combines the CSV importer (including the movie metadata work from PR #45) and target-word milestones #50–52 for desktop and Edge testing. The feature branches remain separate; this branch is not a production release.

Integration changes preserve both offline queue operations, share the media identity picker, adapt targets to `MediaMetaState` and `SubtitleQuery::Episode`, and assign the target tables migration 0021 after media simulations migration 0020.

## Local session

- Desktop: **Savi Feature Test**, identifier `dev.leoncao.savi.features`, separate local library and daemon on port 4031.
- API: localhost port 8080, real Supabase authentication, in-memory test storage seeded read-only with the signed-in learner's events, settings, and OpenSubtitles credentials. No source-database migration or write is performed by the seed helper. Test cloud writes disappear when this API process stops.
- Edge: build `codex/target-words` from the asbplayer fork, version 0.57.0. In Settings → Savi, use cloud URL `http://127.0.0.1:8080` and daemon URL `http://127.0.0.1:4031`, signed into the same Savi account as the desktop.
- Per-machine credentials, the seed helper, and bundle overrides stay untracked. Never commit their contents.

## Manual acceptance

1. Sign into the test desktop and Edge extension with the same account; verify Japanese is selected.
2. Open a real Netflix episode in Edge and load its Japanese subtitle track. Confirm episode identity, request targets, then pause/resume to show the prepared pre-watch list.
3. Play a complete target-containing line normally. Confirm target highlighting and that only acknowledged, sufficiently heard lines become eligible for mining; seeking across a line must not qualify it.
4. Verify the saved card and post-watch target feedback in the test app. Anki export stays opt-in.
5. Export viewing activity using Netflix's Download all CSV control, then use the test app's Netflix importer to preview title matches, resolve ambiguous titles, import selected rows, and re-import to check duplicate handling.

Real playback and CSV import are separate acceptance checks; passing automated tests does not establish either one.

## Automatic importer verification (2026-09-05)

The integration build includes the catalog resolver from `codex/netflix-import`:
alternate titles, punctuation, named episodes, season/arc labels, explicit release
years, viewing-date checks, and reuse of consistent saved series choices. Twenty
new regression tests cover successful matches and ambiguity boundaries.

A clean metadata-only benchmark on the 475-row Japanese subset resolved 393
identities without any saved manual mappings. The real desktop preview, including
previously saved choices, showed 326 ready records, 87 already imported, 52 needing
a match, and 10 needing runtime. The 326 additional records were queued through
the normal UI and successfully synced; no production data was written.

The desktop currently uses local port 8083: an untracked test proxy forwards
catalog GETs to the updated authenticated backend on 8082 and everything else to
the original in-memory test backend on 8080. This preserves the existing sessions
and settings while testing the new metadata response. All three processes must
remain running for this temporary setup. The proxy, credentials, and downloaded
viewing history are untracked. The real feature uses the normal cloud API, with
no proxy requirement.

Verification: desktop app bundle builds; 577 integration UI tests and all 32 cloud
metadata integration tests pass. The importer branch also passed all 335 cloud
tests. The local proxy initially mishandled lowercase Content-Length on POST;
fixing the untracked helper and pressing Sync now drained all 326 queued items.

Repeat-import verification completed through the desktop UI across all 19 pages:
413 records were `Already imported`, 0 were ready, 52 still needed a match, and
10 needed runtime. The import button was disabled at `Import 0 viewing records`.
The app was left on this verified preview with no queued events remaining.

## Grouped review verification

The desktop now groups the same 475 records into 56 expandable show/film groups.
Verified the title search field, review-only filtering (18 groups), expansion of
Cinderella Closet, numeric episode order 1–10, and the shared runtime estimate
control. The preview still has 413 imported records, 52 needing a match, and 10
needing runtime, with zero ready records; grouping did not alter import data.

The test app is left with Needs review only enabled and Cinderella Closet open.
Its group estimate is prefilled with 20 minutes, verified against TMDB's current
`episode_run_time` metadata. It has not been applied or imported; this is a typical
series estimate rather than ten verified individual runtimes. All 585 integration
UI tests pass and the desktop app bundle builds successfully.

## AI-assisted review verification

The ten Cinderella Closet estimates were applied at 20 minutes each and imported
through the desktop. A fresh preview confirmed 423 imported records, 52 still
needing a match, zero ready records, and no queued events.

The grouped preview now includes Suggest matches with AI. It uses the existing
authenticated `/v2/ai/chat` route and server provider keys. Live desktop requests
produced 10 suggestions for 11 Vinland Saga records and 8 for 9 Hell's Paradise
records. The results show catalog season/episode, runtime, and a short reason.
Erased returned no supported matches, preserving the uncertain version. These
suggestions were inspected but not applied or imported. The final build also
retrieved Hell Dogs from its longer Netflix title and suggested the 2022 film
with its catalog runtime of 137 minutes. Its first malformed AI response was
rejected; retry recovered without changing any imported data. The app is left
open on that suggestion for review.

All 601 integration UI tests pass and the final desktop bundle builds. Regressions
cover invented catalog IDs, unknown/repeated records, conflicting repeated-title
choices, future episodes, ambiguous episode numbers, truncated output and retries,
preview-scoped caching, and row changes while AI review is pending. The title
retrieval fallback can search a shorter name when a catalog omits a subtitle;
this never establishes an accepted match by itself.

To use it: Settings → Import Netflix history → expand a show → Suggest matches
with AI → review its checked suggestions → Apply selected matches → Import.
Suggestions are temporary for this preview; accepted mappings use the existing
roaming identity settings. The local test backend processes must remain running.

## Numbering research verification

The current desktop bundle adds web research for numbered records through
`POST /v2/ai/research`, using the existing OpenRouter key and a bounded search
plugin. It considers other catalog seasons and specials, shows the research and
provider citation links, and leaves proposed numbering changes unchecked. Apply
and Import remain separate actions. Ambiguous remakes remain unresolved.

The temporary proxy on 8083 now forwards catalog GETs and this research POST to
the updated, JWT-authenticated backend on 8084. All other traffic still reaches
8080, preserving its 423 imported records and settings. Do not restart 8080:
its test storage is in memory. The older metadata process on 8082 is no longer
required. These helpers and credentials remain untracked.

Verification: 608 integration UI tests, 338 importer cloud tests, 41 focused
integration cloud tests, type checking, and the desktop bundle build passed.
A real provider transport smoke test initially returned unexecuted tool-call
markup. A new regression reproduced this; the parser now rejects that response,
and both research parser tests pass. A retry through the actual transport
returned an untruncated report with five provider-supplied citation links.

The live 99.9 report did not establish a one-to-one mapping to either catalog
special. It is AI-generated research, not a verified crosswalk: source URLs do
not guarantee that every sentence is supported. In particular, its attribution
of a 119-minute runtime to the TBS page was not supported by the page inspected
during review. No suggestion or runtime was applied and no history was imported
by this verification. Supporting a whole record spanning multiple catalog parts
would require additional identity/import design.

The updated desktop launched, but computer-use accessibility calls timed out
after choosing the CSV. Consequently, this revision's complete desktop flow and
visual research panel were not verified live; component tests cover rendering,
source links, and the unchecked numbering-change selection.
