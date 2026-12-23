# Egress release verification, October 11, 2026

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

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
replacement. Local installation does not deploy unmerged backend code. Final
client artifact hashes, final test counts, and observed UI checks are recorded
in this document by #72 after its build completes.

No fresh physical iPhone or Windows machine acceptance was performed. Native
Android background learning is verified; iOS frozen-WebView accounting parity
is not claimed. Green skipped/no-op deployment checks are not build evidence.
Human review and repository checks still apply; dismissing a fixed stale review
is not an approval. No migration, production preview, live deployment or traffic
promotion was performed in this verification.
