> Historical report. Current release status: [October 11 final readiness](../history/egress/egress-final-readiness-2026-10-11.md).

# Episode analysis egress fix

## Scope note (October 11)

This document describes the combined SV-63 client/coverage feature, not the scope of SV-61/#85. The new coverage endpoint is extracted from #85 into its own dependent PR; #85 retains gzip and database/settings controls. #72 contains the client changes.

The persistent player formerly analyzed an unchanged synced transcript after each
20-second library poll. The interim minute timer still downloaded the full report.

The player now retains one account/endpoint/transcript-scoped annotation in memory.
Metadata changes do not analyze again or reacquire unchanged audio. Only visible,
expanded players refresh the small POST /v2/study/coverage overlay at most once a
minute. Explicit learning actions and Retry refresh immediately. Changed transcript,
account, language or endpoint creates a new annotation scope; stale results cannot
publish. Slow requests do not overlap timer requests; initial failures require retry.

The backend coverage endpoint returns only deduplicated term labels or a 64-character
revision when unchanged. It does not retain transcripts or run AI. Gzip is negotiated
for cloud responses. Full synthesis remains fresh on explicit synthesis requests;
it is not confused with the player's token-only overlay.

Before backend rollout, 404/501 is remembered for five minutes. Automatic refresh
never falls back to full analysis. An explicit correction or retry still can. Thus
cross-device labels on old servers require reopening/retrying until coverage deploys.
This is a deliberate compatibility limit, not a claim that unmerged APIs are live.

Release #86 before the egress controls in #85. The coverage endpoint
ships in #90. Release the client in #72 after its dependencies.
The local 0.79.1 integration build preserves newer features for regular desktop and
Pixel delivery. Do not merge/deploy the whole integration branch. Production remains
controlled by user merge and repository workflows. No migrations are added.

Desktop and physical Pixel tests use the regular 0.79.1 integration app, not a downgraded standalone PR build. Existing accounts, recordings and progress are preserved. The first installed test passed four minutes of desktop playback and native Android playback across backgrounding, without library-refresh resets. Final artifact and review evidence is recorded in [the verification handoff](../history/egress/egress-verification-2026-10-10.md).

The reader branch includes the Reading-aware coverage implementation. Keep
its optional `status` field when reconciling #90 into #72. A regression
confirms status changes update the revision and grammar remains neutral.
This change preserves the existing Reading knowledge bridge and adds no
ongoing Anki sync.

Known boundaries: Reading's separate page-level analysis is unchanged. Terms in coverage requests contain lexical surfaces, so request payloads still cost bandwidth; unchanged response bodies are under 100 bytes. Old servers lack cross-device coverage until the backend release. A failed explicit refresh remains retryable from Player settings without an automatic full-download retry storm. Actual billing reduction needs measurement after merge and deployment.
