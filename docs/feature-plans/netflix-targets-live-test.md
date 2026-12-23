# Netflix and target words integration test

> **Feature history.** Use this for the original intent. Check today’s callers and tests before applying any steps or assumptions. [Docs guide](../README.md#which-docs-to-use)

Branch `codex/netflix-targets-test` combines the CSV importer (including the movie metadata work from PR #45) and target-word milestones #50–52 for desktop and Edge testing. The feature branches remain separate; this branch is not a production release.

Integration changes preserve both offline queue operations, share the media identity picker, adapt targets to `MediaMetaState` and `SubtitleQuery::Episode`, and assign the target tables migration 0021 after media simulations migration 0020.

## Local session

- Desktop: **Savi Feature Test**, identifier `dev.leoncao.savi.features`, separate local library and daemon on port 4031.
- API: localhost port 8080, real Supabase authentication, durable local PostgreSQL storage. The `savi-local-test` binary requires an explicit loopback database named `savi_feature_test`; it never uses `DATABASE_URL` or falls back to memory. Optional baseline seeding uses a read-only source connection and preserves existing local settings. Provider credentials are configured separately.
- Edge: build `codex/target-words` from the asbplayer fork, version 0.57.0. In Settings → Savi, use cloud URL `http://127.0.0.1:8080` and daemon URL `http://127.0.0.1:4031`, signed into the same Savi account as the desktop.
- Per-machine credentials and bundle overrides stay untracked. Never commit their contents. The reusable server and service wrapper are tracked; see the recovery section below.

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

### Desktop follow-up

Desktop accessibility recovered in the next session. Previewing the same file
showed 475 records across 56 groups, 52 needing review, 423 already imported,
zero queued events, and a disabled Import 0 button. The 99.9 group contained
19 imported records and the unmatched Netflix Season 3 Episode 1.

Suggest matches with AI initially returned 502; retry completed through the
desktop with five source links and No supported matches found. The expanded
research panel and links were visually inspected. The report concluded that
the available sources did not establish Netflix's numbering. Nothing was
applied or imported. The configured free model remains variable in latency and
research quality; source links do not certify its conclusions.

The report included a Markdown table rendered as literal text. The research
prompt now requests at most three short plain-text paragraphs, beginning with
the specific answer and separating missing information from source conflicts.
Both research parser tests and the updated local backend build pass.

A fresh preview with the format change encountered another 502 with the free
model router. The metadata/research-only process on 8084 was restarted with
`SAVI_OPENROUTER_MODEL=openai/gpt-4.1-mini` overriding the untracked environment
file. This is a local process override, not a production default or a change to
the 8080 history/chat process. Retry succeeded through the desktop, producing
three readable paragraphs and five source links. A screenshot confirmed the
raw table was gone. This one successful request does not establish reliability
over repeated requests. The report still offered no supported single-episode
match; the app is left open on the expanded research panel, with no imports or
mapping changes made during this follow-up.

## Persistent backend and sync recovery (2026-09-05)

This setup supersedes the temporary in-memory/proxy arrangements described above.
The original processes had stopped before recovery; their 423 CSV-import sessions
were not present in a durable backend and have not been reconstructed. CSV source
files and audit artifacts remain available separately.

The feature test now uses `savi-local-test` (build with `--features postgres`) and
an isolated PostgreSQL cluster on loopback port 55431. The binary requires
`SAVI_TEST_DATABASE_URL` pointing to `127.0.0.1:<port>/savi_feature_test`, rejects
URL options that could override the destination, and requires real Supabase JWKS.
An optional one-time seed uses `SAVI_SEED_SOURCE_URL_FILE` and `SAVI_SEED_USER`;
it forces the source connection to `default_transaction_read_only=on`, never
migrates that source, and never overwrites an existing local setting.

`scripts/local-test-service.py` runs the database, backend, or compatibility proxy.
All requests on port 8083 now reach the same backend on 8080; port 8084 is unused.
The runtime, copied binary, cluster, configuration and logs reside under
`~/Library/Application Support/dev.leoncao.savi.features/test-backend/`.
Three user LaunchAgents (`dev.leoncao.savi.feature-test.database`, `.backend`,
and `.proxy`) start at login and restart failed processes. The database wrapper
sets an explicit locale for launchd. Secrets are held in owner-only runtime files.
The production service and regular Savi installation are unchanged.

Recovery verification:

- Backed up the daemon SQLite database and pending event payload before syncing.
- Copied 40,777 Japanese baseline learning events and 6 Spanish events from the
  existing source, read-only; settings restored without overwriting local values.
- Reopened the signed-in desktop and observed the episode player for Trillion
  Game S01E01, with 15:45 of saved audio and 254 subtitle lines.
- All 430 queued word encounters and 7 viewing sessions reached PostgreSQL;
  matching every original UUID confirmed the exact records, not just total counts.
- Force-restarted both the backend and PostgreSQL through launchd; all 437 records
  survived, both health endpoints recovered, and the original backlog remained
  acknowledged. New ambient encounters can queue while the app continues running.
- Both endpoints reject unauthenticated settings requests with HTTP 401.
- Destination/read-only-source guard tests and the existing real-PostgreSQL
  ingest/replay/dedup regression passed. This verifies capture-event sync, not
  the separate target-word generation/highlighting or Drive audio-upload loop.
