> **Historical evidence.** These results apply to the revision and environment tested.

# Egress release verification, October 11, 2026

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](../../README.md#which-docs-to-use)

This is a release-stack record, superseding the historical draft-blocker lists.
Nothing here means merged or deployed. The user controls merging; production
releases must use the repository workflow after merging to main.

## Dependencies and versions

Savi merge order: #86 (live API compatibility) → #85 (database read controls,
0.76.3) → #87 (strict heard receipts, 0.76.4) → #81 (account recovery, 0.76.5)
→ #66 (sleep timer, 0.77.0) → #60 (Reading, 0.78.0) → #61 (native hosts,
0.79.0) → #90 (conditional coverage, 0.80.0) → #72 (client fixes, 0.80.1).
These are stacked PRs: clean diffs against their parent do not authorize merging
a child first. Refresh the child base after each parent lands.

ASB version-only chain: #51 (0.76.3) → #55 (0.76.4) → #54 (0.80.0) → #53
(0.80.1). Coordinate the client release batch with final ASB #53. No extension
behavior changed in those companion diffs. #79 remains separate; its vocabulary
backend is not activated by this stack.

## Founder capture decision

On October 11, Khalifa explicitly answered **“Approve explicit, consented
capture”**. The approved exception is user-initiated Android MediaProjection /
iOS ReplayKit with explicit system consent, local audio storage, and exclusion
of Savi's own playback on Android. It does not allow ambient capture or implicit
audio uploads. Transcript retention remains a separate opt-in. Library word
tools may send text for read-only transient analysis; that endpoint neither
retains transcripts nor invokes AI. Turning those display aids off skips that
analysis.

## Regional database measurements

See [full latency method and results](egress-latency-2026-10-11.md). A read-only
Cloud Run job in asia-northeast2 used the session pooler on port 5432. It was
deleted after testing, with no production traffic change.

- Restore, n=3 medians: fresh parallel old 820 ms versus new 944 ms; warm old
  810 ms versus new 630 ms. Returned PostgreSQL DataRow bytes 9,224,778 →
  8,236,035 (10.7% less).
- Delta, n=5 medians: independent parallel reads 209 ms versus combined
  consistent transaction 539 ms (previous serial transaction 623 ms). The
  additional 330 ms buys one consistent snapshot; it is a measured tradeoff.
- These are libpq measurements, not SQLx endpoint, end-to-end, p95 or cold-start
  claims. Five real PostgreSQL consistency cases, reused-statement regression,
  and 99 route tests passed. They establish bounded/consistent reads, not an
  exact reconstruction of historical billed egress.
- Firebase repeated static download traffic and Supabase database egress are
  distinct incidents. Do not conflate the evidence or claim a billing reduction
  before post-merge monitoring.

## Review and verification

Independent read-only Claude Code reviews used actual model `claude-opus-5-5`.
Findings were checked against source and tests rather than accepted by authority.
Repaired blockers include account-response/save races, recovery unmounting active
playback, incomplete preference retry, sign-out errors, lost native handlers and
Reading provenance, native build prerequisites/lockfiles, source identity and
same-URI Retry, malformed successor handling, UTF-8 journal bounds, and Android
capture-service foreground startup ordering. A final client review additionally
found a daemon metadata refresh reloading HTML audio and a dropped gzip test;
both are fixed in #72 with regression coverage.

The full-source check rejected diff-only claims that the account JWT header had
no consumer (daemon verifies it), that UI PDF/Whisper dependencies were unused
(the inherited import/transcription paths use them), and that read-only library
analysis persisted transcripts. Frozen lockfile installation and backend checks
passed; the compression regression was restored rather than dismissed.

Normal Android captures immutable heard IDs into an account-scoped, bounded
local journal. Uploads require `heardOnceV1` plus a matching receipt echo at the
strict route. Before #87 deploys, events remain local; an older server cannot
silently accept an unsafe retry. This intentionally delays cloud vocabulary
updates and has a 30-day local age bound. Merge the backend first; this is not
an indefinite offline archive or a production capability claim.

Real Pixel instrumentation passed 20 active native scenarios, with the two
phase-dependent cases additionally run as separate cold-process seed/restore
checks. Malformed successor and multibyte journal-bound regressions passed.
Earlier physical locked-screen tests use actual 7.5-second elapsed deadlines,
not fake clocks; they do not establish overnight/battery behavior. Normal-app
playback/navigation/background checks accompany #72's final build record.

## Local delivery and limits

The existing normal desktop and Pixel installations retain user data and the
current local Review/recorder integration. Desktop bundles are backed up before
replacement. Local installation does not deploy unmerged backend code. The final installed build is recorded below.

No fresh physical iPhone or Windows machine acceptance was performed. Native
Android background learning is verified; iOS frozen-WebView accounting parity
is not claimed. Green skipped/no-op deployment checks are not build evidence.
Human review and repository checks still apply; dismissing a fixed stale review
is not an approval. No migration, production preview, live deployment or traffic
promotion was performed in this verification.

## Final installed source and results

Runtime source `56f872acabb24f6f1a893628ed40838065a45e88` (0.80.1) is the
local integration of the reviewed release stack and the previously installed
Review/recording features. Later PR commits only correct prerequisite manifests
already correct in this runtime, tests, documentation, or ancestry.

- Normal desktop `/Applications/Savi.app` executable SHA256:
  `c78ebe7b19138481c41579472c9db40e426ce64de0ffdb39bbb7ef6a14c93cb6`.
  Built artifact and installed executable hashes match. The exercised process
  path is `/Applications/Savi.app/Contents/MacOS/savi`. Pre-update bundle backup:
  `~/Library/Application Support/Savi App Backups/Savi-before-metadata-fix-20261011-162614.app`.
- Desktop actual playback: Violet Evergarden episode 2 resumed at 4:05;
  full player → library → Reading → full player continued to 4:52 without a
  reload. Paused deliberately at 4:55. Earlier installed build also passed
  Settings navigation. Capture was inactive before replacement; no user data
  was cleared.
- Normal Pixel 8, Android 17, package `com.savilanguages.mobile`, APK SHA256:
  `a262e5d17af038bb19e181151d20d51691f937f58faaecc62f3f67b17c6f0ecc`.
  Installed with `adb install -r`. Actual native playback persisted through
  Settings and HOME: 741807 → 762653 ms at 1.1x, error=null. Deliberate pause
  saved 762961 ms. Existing account/library retained. A preceding final build
  also demonstrated 11 distinct durable native heard IDs and two cue rows;
  the last change only stabilizes desktop audio metadata identity.
- Final client: 1,069 UI tests / 132 files; 122 mobile tests / 26 files;
  15 study API tests and 5 Reading API tests; PostgreSQL all-target check;
  frozen dependency validation; normal desktop/Android production asset builds.
- Native prerequisite #61: 936 UI tests / 114 files. Account prerequisite #81:
  757 UI tests / 72 files and 51 desktop tests. Reading merge: 12 focused
  shared card/Reading checks, locked backend compilation and frozen importer
  validation. Final CI status remains authoritative on each PR.
- The daemon metadata regression failed before the fix (published audio became
  null after duration/line-count refresh) and passes after it. Explicit Retry,
  account switches and real Drive audio revisions still reacquire audio.
  A growing local audio file requires reopen/Retry for its new duration; metadata
  changes alone never reset active playback.
- Independent Opus 5.5 final follow-up found no remaining blocking defects in
  the reviewed client. Human approval is still separate. No PR was merged.
