# Review provider pilot and remaining implementation contracts

Recorded September 30, 2026. This supplements the
[Review roadmap](../learning/review-knowledge-roadmap.md). Everything below is a plan unless
explicitly described as implemented there. No production rollout is authorized
by this document.

## Brainbase adapter

Brainbase is being evaluated as an alternative place to run the constrained
Japanese analysis. Keep knowledge, jobs, admission, schedules and action history
in Savi. Credits available on Brainbase do not establish production suitability.

The supported public integration found during research is the managed-agent API,
not a verified drop-in chat-completion endpoint. Use a provider adapter with
submit, inspect, retrieve result and cancel semantics. Persist remote task ID,
attempt ID, prompt/schema/model versions and timestamps against the Savi job.
An ambiguous submission timeout must be reconciled before resubmitting, or one
local task could produce several billable remote runs. Use documented provider
idempotency where available and test its actual scope.

Do not hold Savi's current 40-second provider request open for an entire remote
agent lifecycle. Startup, upload and queue time count toward preparation latency.
Test bounded cue batches with surrounding dialogue to amortize startup, while
keeping per-cue source attribution and validation. A remote task may still finish
after a Savi timeout; retain its identity so the result can be reconciled or the
task canceled instead of silently abandoned. Fence late results by content and
knowledge revision before publishing. Do not accidentally admit all prepared
lines: explicit interest and current knowledge remain admission requirements.

Use a dedicated agent with browser and persistent memory disabled, no Savi
credentials, no production database access and no recurring schedules. Supply
only the selected source text, dictionary candidates and relevant scoped
knowledge. Reading an attached test input is allowed. Provider credentials for
eventual integration belong on the server; a personal browser session is not a
production authentication strategy.

Before adoption, verify:

- Account/model entitlement and billing at the intended task size.
- Exact JSON/ID/source validation, not just a visually convincing answer.
- Contextual Japanese accuracy and coverage of explicit confirmations.
- End-to-end latency, cold start, concurrency and actual billed usage per batch.
- Attachment reliability and whether direct input avoids unnecessary overhead.
- Cancellation, repeated delivery, expired credentials, depleted credits,
  provider outage, partial output and reconciliation after client timeout.
- Permission isolation, retention/deletion behavior and no unintended memory,
  external tool use or shared workspace inheritance.

Compare the same cases against the existing direct-provider path. A successful
Brainbase UI task establishes feasibility of that task only; it does not prove
that the Savi backend adapter, API authentication, constrained-output enforcement
or automatic admission works end to end.

## Word identity and knowledge propagation

Keep lexical identity, meaning scope and learning ability explicit. Inflections
and spelling variants resolve to one dictionary identity. Confirmed word families
cover their explicit meaning scope; do not infer every transitive/intransitive
pair automatically. Treat compounds, idioms and distinct senses independently.
Auxiliaries, particles, speaker labels and sound captions must not become targets.

Use exact indexed IDs for authoritative coverage. Vector search may retrieve
related examples later, but must not declare two words equivalent. Current
dictionary-content hashes and sense indices need a compatibility/migration policy
for dictionary upgrades. Store evidence explaining an identity/family decision
so a correction can be propagated rather than patched on one visible card.

Every known-word confirmation should atomically append an action, update the
knowledge projection and increment its revision. Review, reading help, word
lists, selectors and all connected devices should consume that same service.
Invalidate local knowledge caches by revision; recheck authoritative coverage at
publication even if analysis or a client cache is older. Historical cards require
a mapping audit that preserves ratings, schedules, provenance and listening goals.

## Automatic preparation and capacity

Trigger at capture/import/transcription completion, with a durable local event
and native authenticated outbox drain where content originates on-device. Track
source revision, captured media ranges, transcript availability and sync state.
Register cloud-owned content transactionally. Reconcile filesystem/database
partial failures. Preloaded full subtitle availability is not evidence that the
whole episode was watched or that audio is available for every line.

Retain the existing durable PostgreSQL worker for the next vertical slice. Add
bounded concurrency, provider-wide limits, spending budgets and reserved hover
capacity. Measure representative episodes before choosing larger inference
batches or a managed dispatch queue. If Cloud Tasks is adopted, preserve Savi's
authoritative job table and use one retry owner with a transactional dispatch
outbox and a reconciler. A vector database is not required for this work.

## Failure visibility and sync prerequisite

Expose content-level waiting-for-sync, queued, processing, partial, ready and
needs-attention states. Distinguish no transcript, unresolved vocabulary, daily
admission limits, all-covered results and actual failures. Progress counts must
cover all content jobs rather than the latest 100. Alert on stale progress as well
as explicit errors. Retry transient failures with bounded backoff; billing/auth
failures need operator attention. Preserve useful partial results and a retry
path after repair.

The live Gate capture inspection exposed an additional prerequisite: local
encounters and engagement events were pending sync while desktop Settings showed
a cloud authorization error. Investigate session restoration/token refresh and
native-shell session handoff before relying on cloud knowledge freshness. Pending
local rows alone do not prove the server lacks every corresponding event; a lost
acknowledgment can leave accepted events pending. Verify recovery through both
server acknowledgment and local outbox state, without interrupting capture or
discarding queued records. Keep transcript opt-in distinct from ordinary event
sync; do not silently enable transcript sharing to repair an authentication issue.

## Release order

The consolidated build order and newer hybrid familiarity policy live in the
[Review roadmap](../learning/review-knowledge-roadmap.md#consolidated-implementation-plan).
Missing baseline records alone no longer qualify a target for automatic admission.
Predicted familiarity remains separate from user-confirmed knowledge. Brainbase
evaluation can proceed independently; adoption is not required for the feature.

1. Diagnose and repair authentication/sync while preserving queued capture data.
2. Complete shared knowledge, global propagation and historical mapping.
3. Refine Japanese coverage and build the hybrid learner/admission model.
4. Deliver automatic content registration, validated provider execution and
   truthful per-content status. Complete comparative provider evaluation before
   deciding whether Brainbase merits a production adapter.
5. Run failure/load/real-content evaluations and physical-phone QA.
6. User merges reviewed PRs; repository workflow releases the backend. Review
   schema migration, one-time baseline import, historical reconciliation and
   feature enablement as distinct operations. Previews share production data.

References: [Brainbase managed-agent API](https://docs.brainbaselabs.com/api/index),
[Brainbase model catalog](https://brainbaselabs.com/explore), and
[Cloud Tasks execution constraints](https://docs.cloud.google.com/tasks/docs/common-pitfalls).

Private pilot inputs, source snapshots and results remain local evidence artifacts,
not repository fixtures. The pilot uses captured Japanese text; it does not
verify audio comprehension or change the user's review queue.

## Initial pilot result

A dedicated Kafka-runtime agent configured for Claude Opus 5 on an S-size sandbox
completed eight real captured-subtitle cases in 3 minutes 46 seconds. First token
was reported at 35.2 seconds. Browser and persistent memory were disabled. The
agent read the attached candidate/evidence file and used nine tool calls. This
measures a managed-agent UI run, not a direct inference API or production latency.

All eight first-pass cases passed Savi's actual Rust `review_pipeline::validate`
function locally, with exact candidate point objects and source quotes. Contextual
checks showed correct exclusion of sound captions, speaker labels and irrelevant
homophones; appropriate inflection handling; and several correct prior-knowledge
matches. These structural checks are not a claim that every admission would be
appropriate for the learner.

Two gaps remain:

- **Coverage is too narrow in an observed case.** The first pass treated ordinary
  positive-evaluation uses of 立派 as separate learning needs because the stored
  gloss described an honorable decision while the new context described an
  impressive team. A focused follow-up kept that distinction. Dictionary sense
  numbering must not by itself establish a new learning need; define and test
  coverage across overlapping ordinary meanings, with genuinely different senses
  still distinguished. Some basic vocabulary also lacks baseline coverage. These
  gaps must not be mistaken for evidence of actual learner difficulty.
- **Prompt-only JSON is insufficient.** The first final answer was raw JSON, but
  the verification follow-up prefixed its JSON with prose. Extracting the JSON for
  an offline diagnostic passed the validator; the untouched response would fail
  strict JSON parsing. Require a supported typed-output boundary, or explicit
  bounded format repair plus validation, before provider integration. This
  follow-up shares conversation history and is not an independent fresh-context
  verification experiment.

The focused follow-up took 1 minute 9 seconds. At the first available agent-level
usage report, the pilot showed 106.8 chat credits plus 0.3 sandbox credits; reporting
was delayed and had not yet incorporated all later activity. Do not extrapolate
production cost from this small managed-agent run or a shared wallet delta.

Recommendation: retain Brainbase as an evaluated provider option, not a validated
drop-in production fallback. Next experiments should compare direct input with
file-driven runs, enforce the output contract, and test the revised coverage
policy before increasing workload. No live Savi reviews or knowledge records were
created by the pilot.

## Revised pilot result

The September 30 retest used a fresh task with the original eight cues plus four
explicitly synthetic controls. It supplied the existing confirmation examples as
a learner profile, separated inferred familiarity from recorded coverage, and
allowed ordinary overlapping meanings to share coverage. Inline input and compact
candidate/evidence indices replaced attachment reading and model-copied objects.
A local resolver restored exact dictionary objects for backend validation.

All 12 cases passed strict raw-JSON and local policy validation, then the existing
Rust lexical validator. Fifteen targeted regression/control assertions passed.
The boundary also rejected eight deliberately malformed/inconsistent responses.
An additional same-conversation cue-164 follow-up returned raw JSON and retained
coverage, reproducing and passing the earlier formatting-failure scenario. It is
not independent verification or proof of provider-enforced schema reliability.

The model inferred ordinary common expressions as familiar without fabricated
knowledge IDs and covered the overlapping ordinary evaluation meaning previously
split too narrowly. Explicit synthetic Learn/Known actions overrode inference;
the no-hover control generated no proposals. For eight original cues under
simulated deliberate hover, it skipped 18 target occurrences, deferred one and
proposed five. Those proposals are not learner-confirmed vocabulary gaps.

First pass completed in 2m18s with zero tool calls, versus the earlier observed
3m46s and nine calls. First-token latency was 2m10s, worse than before. Follow-up
took 33.3s with zero tools. Latest completed-task accounting displayed about 95.2
credits for both turns; reporting can settle later. The earlier pilot now displays
about 131.3 credits, superseding its provisional 107.1 reading. Changes in input,
output format and case count prevent attributing speed or cost differences to one
change. Task duration includes idle gaps; do not use it as total inference time.

This remains a local pilot. Savi does not yet consume the new familiarity/admission
fields, and the production sync prerequisite is unchanged. Next evaluate both
proposed and skipped targets on unseen content with learner judgments and grounded
Japanese frequency data. Model-generated difficulty labels alone cannot establish
mastery or its absence. Preserve private inputs and results outside public fixtures.
