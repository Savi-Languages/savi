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
The local 0.79.1 integration build preserves newer features for regular desktop and
Pixel delivery. Do not merge/deploy the whole integration branch. Production remains
controlled by user merge and repository workflows. No migrations are added.

Desktop and physical Pixel tests use the regular 0.79.1 integration app, not a downgraded standalone PR build. Existing accounts, recordings and progress are preserved. The first installed test passed four minutes of desktop playback and native Android playback across backgrounding, without library-refresh resets. Final artifact and review evidence is recorded in [the verification handoff](egress-verification-2026-10-10.md).

The reader branch includes the Reading-aware coverage implementation; keep its optional `status` field when reconciling #85 into #72. A regression confirms status changes update the revision and grammar remains neutral. No ongoing Anki sync is added by this change; the existing Reading knowledge bridge remains as before.

Known boundaries: Reading still analyzes individual pages when opened, but merely closing a word dialog no longer reanalyzes the page. Terms in coverage requests contain lexical surfaces, so request payloads still cost bandwidth; unchanged response bodies are under 100 bytes. Old servers lack cross-device coverage until the backend release. A failed explicit refresh remains retryable from Player settings without an automatic full-download retry storm. Actual billing reduction needs measurement after merge and deployment.


Adversarial follow-up: parsed historical evidence and its baseline are cached per
instance/account/language, with 64 entries, 16 fixed single-flight shards, a
five-minute TTL, and invalidation after local knowledge/baseline writes. Coverage
reuses its existing projection. Every cache hit still checks the snapshot's age;
expired evidence cannot be prolonged by caching. Cross-instance auxiliary evidence
may lag by up to five minutes. `watch_context` diagnostics report payload bytes
and elapsed time without logging keys or learner text. They are not billed bytes.

The installed-app navigation test found a separate remount: App moved PlayerView
between its root and AppShell. The player now stays in the same shell slot while
CSS hides navigation on full-screen routes. A regression asserts the same audio
node across full player, compact player, Settings and Reading. A failed automatic
overlay refresh retries after five minutes; initial/explicit full-analysis failures
still require a user retry. Desktop JWT renewal only refreshes knowledge when the
account actually changes.
