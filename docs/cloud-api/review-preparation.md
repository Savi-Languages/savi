# Background vocabulary preparation

For the end-to-end component status, provider health check and proposed automatic
ingestion/failure handling, see the [Review roadmap](../review-knowledge-roadmap.md).

Opt-in Japanese review path. `saviBackgroundReview=true` selects it; existing
accounts keep the legacy path until deliberately enabled. Preparation sends
subtitle text to the cloud only after this preference is enabled. It never sends
audio, and never creates a review until a deliberate paused hover is recorded.

## Data flow

1. The desktop shell discovers completed local sidecars without opening Review.
   Existing Drive metadata listings discover cloud recordings, and database insertion
   of a Japanese Reading document enqueues a durable source cursor. Consent applies
   to existing and future saved content. Captured uploads use batches of 100;
   Reading ingestion processes 25 sentences per transaction. Each batch persists
   before acknowledgment. The desktop app must be running to upload local content.
2. A bounded worker claims one job with `FOR UPDATE SKIP LOCKED`, a unique lease
   token, and a four-minute lease. Restarted instances reclaim expired work;
   superseded workers cannot publish their analysis. Five failed attempts produce
   an explicit failed state, with a user retry action.
3. Lindera/IPADIC identifies lexical candidates; JMdict supplies sense identities,
   spellings and meanings. Phrase candidates must begin with content vocabulary
   and cannot end with auxiliary/particle chains. This prevents まし+た from being
   misinterpreted as the homophonic noun 真下.
4. The strong model selects dictionary-bound contextual senses using relevant
   Savi baseline records. Provider-constrained JSON is validated again against
   supplied identities and exact source quotes. Possible re-teaching conflicts
   receive a second assessment. There is no numeric model-confidence gate.
5. Hover reuses the prepared cue. Admission checks current explicit knowledge
   inside the same account transaction lock used by review feedback. Repeated
   hovers reuse the learning point; they never reset its schedule.
6. `already_known` writes Savi coverage atomically with the immutable action.
   Conjugations share the dictionary identity; explicit family confirmations
   enter as scoped baseline evidence. Meaning coverage does not suppress a
   separate listening exercise.

New targets respect `saviAutoAdmit` and `saviDailyAdmissions` (0–20). Overflow
remains candidate-only and is retried after the UTC daily boundary. A saved
candidate or bookmark is never ready practice. Errors, disabled processing and
completed zero-target analyses remain distinct states.

## API

All routes require the normal account JWT. Jobs and vocabulary are account-scoped.

- `POST /v2/watch-review/prepare`: `{lines: SaveItem[]}`; 1–100 Japanese cues.
  Returns analysis IDs immediately. Does not register interest.
- Existing `POST /v2/watch-review` with `kind: "hover"`: when enabled, returns
  `{decision: "pending" | "saved" | "skipped", analysisId, items}`. Pending work
  is durable; clients do not need to hold the request open for AI.
- `GET /v2/watch-review/analysis/{id}`: state, attempts and reason code.
- `POST /v2/watch-review/analysis/{id}`: retry the account's failed/retry job.
- `PUT /v2/watch-review/baseline`: `{records: Knowledge[]}`; atomic one-time
  import (8 MiB request limit). A second import reports `imported:false`; it cannot overwrite later
  confirmations. Source entries contain forms, scoped meaning and provenance
  category (`confirmed` or `established_prior_study`). Context-only, malformed,
  unreviewed and sentence-only entries are not promoted into word mastery.
- `GET /v2/watch-review`: includes the latest 100 background job summaries.

`scripts/prepare_review_baseline.py` converts an existing frozen baseline and
optional family confirmations without contacting Anki, the network or a database.
It produces a private import payload for the intended account/environment. The
original baseline remains the detailed provenance artifact. Importing sets
`saviVocabularyBootstrapped`; recurring Anki snapshots are then rejected even if
background processing is subsequently disabled. Hovers then report paused; the
client receives a retryable HTTP 503 instead of falling back to the old Anki selector.

## Storage and operating boundary

Migration 0026 adds jobs, an import marker and an indexed vocabulary projection.
No private learner data is checked into this repository. Analysis results include
model identity and verification state. Knowledge writes and publication share
advisory-lock namespace 42 with existing review actions.

Worker startup requires `SAVI_REVIEW_WORKER=1`. The proposed merged-main deployment
keeps one production instance with unthrottled CPU, intentionally replacing
scale-to-zero so jobs progress without requests. This increases idle compute
cost. PR preview deployments explicitly set the worker flag to 0 and retain zero
live traffic. Preview databases are shared: do not run migration or mutation QA
there. Use an isolated local PostgreSQL database; keep this PR draft until release
review is complete. Nothing in this change authorizes merging or deploying locally.

## Verification and limits

Regression coverage includes durable hover acknowledgment without an AI call,
prepared reuse, worker lease fencing, account isolation, late bootstrap fencing,
known feedback racing with analysis, conjugation/compound separation, daily
quota overflow, and the ました/真下 failure found by real-model evaluation.
PostgreSQL tests require an explicitly named loopback database on port 55439.

The opt-in `review_pipeline_eval` example sends only synthetic sentences through
the configured strong provider. Six smoke cases passed after fixing the false
ました candidate. This is a smoke evaluation, not an accuracy estimate or a
comprehensive Japanese benchmark. The full historical queue remains an audit
fixture; the change does not automatically rewrite its legacy exercise identities.
The legacy extra-episode discovery selector is disabled in the new mode or after
baseline import, because it still relies on the older Anki snapshot. Its replacement
is separate follow-up work; it cannot quietly bypass Savi knowledge checks.
Only dictionary-resolved vocabulary/expressions are automatically admitted;
unsupported slang and ambiguous interpretations can remain pending. Grammar
exercises are not introduced by this vocabulary path.


For reproducible synthetic UI QA, run `cargo run -p savi-cloud --example
review_pipeline_qa`, then `SAVI_CLOUD_PROXY=http://127.0.0.1:54585 pnpm --filter
@savi/web dev --host 127.0.0.1 --port 54586` and open
`http://127.0.0.1:54586/qa/index.html?pipeline=1`. This uses in-memory data,
loopback-only serving and a development account; no provider or production writes.
The two seeded targets are fixture analyses, not evidence of model accuracy.

### Validation recorded for the implementation draft

- 714 shared UI tests pass; TypeScript checks and the web production build pass.
- 44 focused cloud integration tests pass with the PostgreSQL feature enabled;
  the new PostgreSQL publication test executes against an isolated loopback DB.
- Both cloud feature configurations compile. The 178 cloud library tests passed
  across the full run and a focused rerun of the corrected migration-order test.
- Three baseline-converter tests pass, including Japanese UTF-8 byte limits.
- Six real-provider synthetic cases pass. The first run exposed the polite-ending
  false positive; the fixed candidate builder has a dedicated regression test.
- Manual synthetic UI QA: known 食べる disappears immediately and after reload;
  食べ物 remains separate; 30 repeated cached hovers add nothing. This fixture
  uses in-memory storage and cannot establish production latency or AI accuracy.
- Desktop client integrated over the installed 0.78.3 source, built with the normal
  identifier, installed with a recoverable backup, and exercised at the normal
  application path. Production capability gating leaves the new mode disabled
  until the backend release. The existing legacy discovery preference can still
  start its existing scan when opening production Review before cutover.
- Physical-phone verification remains pending. A connected Pixel 8 was observed
  during the later local integration check; this is not completed phone QA.
- Claude CLI critique was attempted but returned unusable tool-call markup;
  independent critique was unavailable, not passed.

Release review must account for the always-on worker cost, the 10,000-job account
cap (new hovers evict idle speculative/completed jobs; bulk preparation stays bounded), dictionary-content identity changes across
future dictionary upgrades, and historical exercise migration. Keep the PR draft
while these rollout decisions and the phone check are outstanding. No production
baseline import or backend deployment was performed as part of implementation.

## Draft extension: familiarity, correction and provider receipts

Each target now includes `familiarity`: `likely_familiar`, `uncertain`, or
`likely_unfamiliar`. Missing older values default to `uncertain`. Only the last
category is eligible for automatic admission; uncertain hovered targets remain
optional candidates, and inferred-familiar targets remain in analysis evidence.
Frequency data is optional, not an admission filter. The profile includes at most
64 vocabulary records plus the total recorded-evidence count, not a certified level.

`POST /v2/watch-review/retry` retries all failed/deferred jobs for the signed-in
account, including jobs outside recent activity. `POST /v2/watch-review/reconcile`
queues legacy vocabulary cues and holds previously scheduled unmapped targets as
candidates; schedules and grades remain preserved. Only exact single targets in
the same source cue receive an identity link. Mixed targets remain unmodified for
inspection. Identity linking also records validated baseline-to-point coverage.

`GET /v2/watch-review` includes `knowledgeRevision` and `contentProgress`, an
aggregate of all stored jobs grouped by episode and status, with counts and earliest
next attempt time. This is not a full content manifest: a missing local transcript
or an unsynced cue cannot be counted by the cloud. `deferred` means contextual
ambiguity, distinct from a provider failure. Manual retries remain explicit.

Native desktop reconciliation runs every 30 seconds independently of ordinary
sync and the hidden webview. It requires the background-review setting, reads
Japanese library sidecars, and uploads one changed episode per cycle in batches
of at most 100 lines. Files are the durable retry source; cloud deterministic cue
IDs make restarted uploads idempotent. Failed uploads retain eligibility. Account
changes clear the local cache; access-token rotation does not re-upload all files.
No credentials are written to disk by this path.

### Optional Brainbase provider

Set `SAVI_REVIEW_PROVIDER=brainbase`, `BRAINBASE_API_KEY`, and
`SAVI_REVIEW_BRAINBASE_AGENT_ID` on the backend only. The agent must have no
unnecessary tools, memory or external connectors. The adapter uses the documented
[thread API](https://docs.brainbaselabs.com/api/index), never browser credentials.
It persists intent before thread creation, then the returned thread ID. Subsequent
worker claims poll that receipt. A lost create response produces
`brainbase_submission_unknown` and requires operator reconciliation; retry never
blindly creates another run. Polling ends after ten minutes. A terminal reply must
be a single assistant message containing raw schema-valid JSON; source/identity
validation still runs in Savi. Possible coverage conflicts still require the
configured direct-provider verification pass, so lack of that verifier defers work.
Ten retained starts per account/hour is an initial request-count guard, not a
credit-denominated budget. Receipt-bearing jobs are not speculative-cache victims.
Live API execution and credit calibration remain unverified; the provider is opt-in.

### Capture handoff and worker capacity

The native desktop loop prepares saved Japanese sidecars without opening Review.
Before Drive sync reclaims a verified local upload, it separately obtains the
preparation receipt for each batch. Offline or rejected preparation retains local
files and reports that vocabulary sync is pending; an explicitly disabled review
preference permits normal cleanup. Retries and application restarts reuse durable
job identities. Manual deletion is not a durable content outbox.

The PostgreSQL claim transaction enforces at most four active leases globally,
with background claims limited to three and the remaining slot reserved for
interested lines. Multiple service instances share the same bound. User-facing
progress aggregates all stored jobs, including failures outside the latest 100.


### Worker health

`GET /v2/review-worker/health` is a public, content-free operational probe. It
returns HTTP 200 with `{"status":"healthy"}` while the shared worker heartbeat
is at most five minutes old, otherwise HTTP 503 with `unavailable`, `stalled` or
`storage_unavailable`. It is separate from HTTP process liveness. The authenticated
Review listing includes `workerHealth`, and the UI surfaces a service warning.
See [operations/review-worker.md](../operations/review-worker.md). No production
uptime monitor or alert delivery has been configured by this implementation.


### Versioned captured sources

New clients POST `/v2/watch-review/prepare` with `staged:true`; the response must
include `contentVersioning:1`, `status:"staged"` and every requested analysis ID.
Staged batches cannot run automatically. Once every batch is acknowledged, PUT
`/v2/watch-review/content` with `sourceId`, `episodeId`, `expectedRevision`,
`analysisIds` (at most 10,000), and optional `deleted`. The source ID is
`captured:<captureId-or-episodeId>` for library sidecars. The response is the
complete manifest with its incremented `revision` and fingerprint. Identical
commits are idempotent even if their acknowledgment was lost. A different stale
snapshot is HTTP 409; do not blindly reread and overwrite it.

GET `/v2/watch-review/content?sourceId=...` returns the authenticated account's
manifest or null. Explicit deletion uses the current revision, an empty ID set,
and `deleted:true`; deletion remains permitted when background preparation is
paused. App episode deletion waits for this acknowledgment before removing media.
An offline/stale upload cannot undo it. Old workers lose their lease and cannot
publish. Grades and knowledge remain intact; old source-backed practice is hidden
until valid context is available. This protocol does not treat Drive reclamation
as source deletion. Bare filesystem deletes need separate reconciliation.

The older unstaged preparation shape remains accepted for existing callers and
synthetic fixtures. All updated captured-source clients use the staged protocol.

## Bounded reads and conflict handling

`GET /v2/watch-review?previous=<revision>` omits unchanged item/history payloads;
background status remains compact. The UI polls only while visible. Revision
cursors are account/backend scoped. Vocabulary uses its own conditional endpoint
and a persisted offline label map; rejected oversized revisions are also remembered.

A captured source with empty or incomplete timing is not committed. The previous
complete manifest stays authoritative. Identical or monotonically extended sources
can reconcile a lost revision cursor; divergent edits and tombstones require an
explicit source change. Native SHA-256 receipts survive restart, and an unchanged
conflicting source is parked instead of uploaded hourly. The UI shows the conflict.

Known and Return to learning are online-acknowledged Review corrections. Generic
Words corrections also have an offline outbox. Analysis can link an existing
confirmed meaning to a dictionary identity, but cannot create confirmed mastery
from a model's familiarity estimate. Uncertain targets remain suggestions.

A baseline import is one atomic request, at most 5,000 records and 8 MiB. The
prepared private baseline has 1,438 records and is 2,216,608 bytes as compact UTF-8
JSON. Do not split it into multiple requests: the one-time marker rejects later
imports. No baseline import has been performed in production for this change.
