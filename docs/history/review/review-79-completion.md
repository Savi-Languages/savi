> **Historical evidence.** This report describes the review of PR #79 in October 2026.

# Review #79 completion and egress acceptance

Verified October 11, 2026. Feature base: #72 (`8f55317a`). The user controls merging. No production migration, baseline import, deployment, or feature activation has been performed.

## Implemented

- [x] Integrated the release stack through #72, retaining pool and instance limits; version 0.81.0.
- [x] One-time Savi vocabulary baseline, explicit scoped confirmations, shared revision invalidation, and recurring Anki cutover.
- [x] Automatic preparation for saved native captures, discovered complete Drive transcripts, and cloud Reading ingestion (25 sentences per batch).
- [x] Consent gates, Japanese-only admission, bounded profile evidence, source manifests, tombstones, stable receipts, conflict parking, and staged-job expiry.
- [x] Independent hover evidence survives unrelated capture tracks. Changed/deleted managed sources invalidate dependent analysis; matching interest transfers to replacement context.
- [x] Offline vocabulary cache and queued decisions are account-scoped; reconnect updates revision and coverage without another baseline import.
- [x] Compact conditional Review polling, indexed job progress, bounded worker concurrency and daily analysis-start allowances.
- [x] Failure visibility, retry controls, per-lane heartbeat, and release operations documentation.
- [x] Normal desktop and Android 0.81.0 installed locally, retaining user data; physical Pixel Review/native playback checks completed.
- Hosted CI and draft/ready status: see the current receipt in [PR #79](https://github.com/Savi-Languages/savi/pull/79). Readiness requires green CI; local acceptance is complete.

## Verification evidence

42 pipeline tests and 26 Review API tests pass against isolated local PostgreSQL at 127.0.0.1:55441. Contract tests create fresh UTF-8 databases and migrate them. A configured database failure now fails loudly; an older persistence test that previously skipped under another environment variable has been connected to the same fixture setup.

The shared UI suite passed 1,090 tests across 134 files before the final deletion regression additions; all 11 preparation/deletion client tests then passed. Cloud library: 191 passed. Native preparation: five passed. Reading/mobile API suites: six and 15 passed. Shared/desktop/web TypeScript checks passed. The final local 468-case browser matrix passed 438 tests with 30 intentional skips after correcting stale word-label selectors. The hosted suite is divided into six viewport-sized shards with one browser worker each, retaining every case, reducing media/timer contention and allowing failure diagnostics to flush before the job deadline. The current hosted receipt is recorded in PR #79. Tests retain behavior assertions while updating labels, account-scoped positions and the strict heard-event receipt fixture.

Egress acceptance: 240 unchanged Review polls returned 48,480 response-body bytes with zero history reads. The knowledge overlay test folded 99 exposure changes without reloading the baseline. Prepared source receipts, metadata revisions, conflict parking, bounded status/profile responses and idle worker polling cover the repeated-read paths. These are controlled regression measurements, not a promise of zero network use or an attribution of historic Supabase/Firebase billing.

Primary provider: six real synthetic cases passed with claude-opus-5, taking 3.9–6.7 seconds each. Tests covered known inflections, negative forms, separate compounds, confirmed family scope, an uncovered expression and caption noise. This does not validate learner-level accuracy, whole-episode cost, fallback billing, or the optional Brainbase transport.

The private baseline is prepared locally: 1,438 records, 2,216,608 compact UTF-8 JSON bytes, below the 8 MiB endpoint cap. It has not been imported into production.

## Installed-client and physical-device acceptance

Integration source `c05840cb551c645cbdc28ae10ee8435839787fba` contains feature `f15cf990` plus the existing local recording diagnostics and QA build wiring. Later SQL/test/documentation changes do not alter the delivered client behavior.

- `/Applications/Savi.app` 0.81.0 executable SHA-256: `1dd2d20c79b2b0daf51168f2607babebbab679500fcf8f27eb160121c6aebae0`. Verified process path. Previous bundle retained in the timestamped Savi App Backups directory. User library and credentials preserved.
- Normal Android APK SHA-256: `bb3456e00f65c32da37b8d42a04ffac840c581a38958946dc258e88d1ab51a3d`; package com.savilanguages.mobile, versionCode 81000. Pixel 8 / Android 17. Library and Review menu load normally.
- QA APK SHA-256: `273052a034af03c446724441958f07daff373d39faffbc92b6e89e6de28035dc`; package com.savilanguages.mobile.qa. Uses only loopback synthetic Rust data and bundled audio, with real shared Review UI and native audio engine.
- Desktop QA marking 食べる known suppressed it on the phone while 食べ物 remained. Phone marking 食べ物 known then suppressed it on desktop. Return to learning survived a cold QA app restart. Revealing the answer and rating completed the session with “1 reviewed · 0 skipped.”
- Native MediaSession confirmed playback from 4,000 ms, PLAYING at 4,040 ms, then PAUSED at 6,151 ms for the 4–6 second sentence. First observed native PAUSED-to-PLAYING transition was 836 ms. This is one synthetic cold-load observation, not a production latency percentile or acoustic measurement.
- Both regular clients remain on their production configuration, with playback paused. The normal desktop loaded 170 episode groups / 66 ready items. Its pre-existing enabled legacy discovery setting attempted a scan and displayed a strong-AI error; this is current backend behavior, not a deployment of #79.

## Independent review

Claude Code CLI used actual `claude-opus-5-5`. Complete critiques and evaluated dispositions are in [the adversarial report](review-79-adversarial-review.md). The final focused code review found no remaining code-level merge blockers, conditional on green CI and execution of the PostgreSQL contracts. Physical acceptance is now complete. This is independent critique, not human approval.

## Hosted browser follow-up

The original single job exceeded its 15-minute budget. Six shards with one browser worker retain all cases and reduce timing contention; subtitle-stop tolerances were not loosened. A separate, explicitly labeled `browser_probe` dispatch mode runs only Reading playback diagnostics, skips Rust/build checks and cannot cancel the normal full run. It is not merge-readiness evidence by itself.

Linux Playwright WebKit still failed a paused seek exactly to the end of the synthetic 12-second WAV. Run [38200949240](https://github.com/Savi-Languages/savi/actions/runs/38200949240) reproduced the same `MEDIA_ERR_NETWORK` (code2, `Media failed to load: R2:`) in a bare HTML audio element with no Savi player or URL revocation. macOS WebKit reports no error for the control. [Issue #91](https://github.com/Savi-Languages/savi/issues/91) preserves the evidence and removal criteria.

The dedicated EOF test remains an expected failure only for Linux WebKit, only after the bare control matches the exact recorded error. Setup failures, changed errors and an engine fix all fail CI so the annotation is revisited. Other engines must pass EOF rewind. Ordinary rewind and half-speed run on every viewport; assertions inspect the actual `seeked` event and require no media error. The delayed-audio test now serves the identical generated WAV directly rather than transferring a 384,044-byte number array through Playwright for every request (7.6 seconds in the failure trace). Its 1.1-second artificial delay and 4.9–6.5-second resume assertion remain intact. These changes are QA-only and do not alter installed application behavior.

## Release boundary and residual limits

Savi merge order: #86 → #85 → #87 → #81 → #66 → #60 → #61 → #90 → #72 → #79. Version companion: ASB #51 → #55 → #54 → #53 → #56. Actual Netflix hover capture depends separately on ASB #50; #56 only updates its advertised version and does not substitute for #50's Netflix acceptance.

After user merge and repository deployment: inspect migrations/worker health, import the reviewed baseline once, reconcile historical cards, enable consented preparation, verify an actual learner correction and monitor database and hosting traffic separately. Previews share production storage and are unsuitable for mutation QA. Configure and verify an operator alert using an existing approved channel.

The warm unthrottled worker instance incurs idle compute charges. Daily limits cap analysis starts, not dollars or provider requests within a start. Keep optional Brainbase disabled until terminal-receipt recovery and live transport verification are complete; fallback provider billing remains unverified. Changed subtitle tracks that had already adopted a capture identity can lose active interest when that source is replaced; stored evidence/history is retained. Deletion waits for server fencing when source state is unknown. Full data-erasure and unlimited-library retention are not claimed.


## October 18 review follow-up

All three findings on `992dec2958ce` were reproduced and fixed in `a50ab85fc` and `e444df22b`:

- Captured-transcript preparation requires both Background Review and explicit transcript-sync consent. Native and shared clients recheck before each batch; the server checks staging and activation. Explicit hover admission and already-uploaded Reading documents retain their existing consent paths. Deletion does not require upload consent.
- Explicit local episode deletion persists an account/backend-scoped metadata tombstone before removing media, without waiting on cloud settings. Retries survive restart and account changes, accept additions during an in-flight drain, and isolate individual failures. Cloud retirement is eventual while offline. An older backend returning 404 is parked until startup/account entry instead of being polled every 30 seconds. A durable-storage failure keeps the media rather than losing the retirement intent.
- Warm Japanese projections cache the knowledge revision for five seconds. Bootstrap and both Review and generic word corrections invalidate it immediately on the writing instance. Per-user locks coalesce cold reads, and a generation guard prevents a pre-write read from repopulating a stale revision. Other cloud instances see corrections within the five-second bound.

The regression tests failed on the original code, including 99 additional revision queries for 99 warm reads. The fixed warm-read loop makes zero additional revision queries and observes a correction through the real write handler immediately. Final shared UI suite: 1,105 tests passed across 135 files; all workspace TypeScript checks passed. Two player test fixtures were updated to supply the account field consumed by startup retirement reconciliation. Native preparation: six tests passed. Cloud library: 192 passed. The final focused cache/projection checks passed. Isolated PostgreSQL contracts: 42 pipeline and 27 Review API tests passed, including server consent enforcement and consent-free retirement. The real Delete confirmation UI was tested with cloud settings and content requests offline.

Claude Code independently reviewed the changes using actual `claude-opus-5-5`, with follow-up checks after fixes. Its final follow-up reported no remaining blockers. Its conditional hover concern was disproved by inspecting ASB's separate POST `/v2/watch-review` call; its repeated-404 concern was fixed and regression-tested. This is an independent code review, not human approval.

The desktop client fixes were integrated onto the existing newer local `0.81.1` source line (`39252257f6bc`) as local commit `20027ed71f41`, preserving the recording/subtitle repairs. The normal `/Applications/Savi.app` was backed up, replaced, and verified via process path, executable hash, `/v2/info`, healthy daemon, intact library, and consent-settings UI. The normal Android package was updated to `0.81.1` (81001) on the physical Pixel 8 with data preserved; identity and bundled source were verified. The phone became actively used, so its post-install visual smoke check remains unverified. The desktop smoke check does not substitute for that physical-phone check.

No production backend was deployed, no PR was merged, and no production database was used for mutation tests. The reserved PR version remains `0.81.0`; the local integration build is not a release. Exactly one Savi checkout remains.


## October 18 CI cache follow-up

Both backend workflows on `0b5d8b117` exposed a gap in the earlier local validation:
`reading::savi_cutover_fences_warm_anki_and_coverage_caches_across_instances` failed.
Reading discarded the old Anki snapshot after observing the authoritative import
marker, but its independently cached vocabulary revision could still predate the
import. The response then omitted newly imported known words. An explicit
`fresh:true` coverage request also failed to invalidate this revision cache.

The repair observes the one-time marker before choosing a projection on Reading,
episode-analysis and coverage routes. A bounded per-instance/account marker set
invalidates the pre-import revision once, under a lock, and the generation guard
fences older in-flight revision loads. Episode status, bucket, flagging and
synthesis use the same refreshed projection. Explicit coverage refresh now
invalidates the knowledge revision, including before a terms-resend response.
Ordinary sibling corrections retain the five-second TTL, while warm reads make
no additional revision queries. The existing authoritative import-marker read is
unchanged; this does not claim that coverage makes no database queries at all.

The original CI regression and new explicit-refresh and Reading/episode tests
failed before the fix and passed after it. Coverage includes a nonzero revision
before import, account isolation, stale-load fencing, bounded marker metadata,
compact unchanged responses, actual five-second expiry, and query-count checks.
A real disposable PostgreSQL database with independent connection pools passed
baseline cutover and subsequent explicit correction refresh. That acceptance
check now runs in the Heard receipt backend workflow. The existing real-Postgres
receipt and storage checks also passed. The local database was stopped and removed.

Claude Code CLI, verified as `claude-opus-5-5`, reviewed the diagnosis and final
implementation independently. It found no P1/P2 blockers in the chosen fix. Its
broader combined-marker-query proposal was not needed for the existing bounded
freshness contract. Remaining nonblocking limits: marker eviction above 64 active
accounts may cause extra refreshes, and the existing global generation can reject
unrelated in-flight cache fills while leaving their warm entries intact. Requests
that overlap the import transaction are not a cross-route atomic snapshot; a
subsequent request observes the committed marker.

This repair changes server behavior only. No client installation, production
migration, production deployment or merge is part of this follow-up.
