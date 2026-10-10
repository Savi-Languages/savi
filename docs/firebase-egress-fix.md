# Episode analysis egress fix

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

Release: backend in #85 after #86; client changes in #72 after its existing bases.
The local 0.79.0 integration build preserves newer features for regular desktop and
Pixel delivery. Do not merge/deploy the whole integration branch. Production remains
controlled by user merge and repository workflows. No migrations are added.

Verification records will be added after final device checks and independent review.
