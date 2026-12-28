# Episode analysis cache and coverage

The player retains one account/endpoint/transcript-scoped annotation in memory.
Metadata changes do not analyze again or reacquire unchanged audio. Only visible,
expanded players refresh the small POST /v2/study/coverage overlay at most once a
minute. Explicit learning actions and Retry refresh immediately. Changed transcript,
account, language or endpoint creates a new annotation scope; stale results cannot
publish. Slow requests do not overlap timer requests; initial failures require retry.

The backend coverage endpoint returns only deduplicated term labels or a 64-character
revision when unchanged. It does not retain transcripts or run AI. Gzip is negotiated
for cloud responses. Full synthesis remains fresh on explicit synthesis requests;
it is not confused with the player's token-only overlay.

On servers without coverage support, remember a 404 or 501 for five minutes.
Only an explicit correction or retry may fall back to full analysis.

Keep the optional Reading `status` field in coverage revisions. Grammar changes alone leave the revision unchanged. See [device checks](../history/egress/egress-verification-2026-10-11.md) for the measured scope.
