# Savi Review: end-to-end status and next steps

Status checked September 30, 2026. This is the reference for the agreed product
behavior, what the implementation draft contains, and what remains. Update it
when implementation or release evidence changes. Implementation details live in
[background vocabulary preparation](cloud-api/review-preparation.md).

The [provider pilot and remaining implementation contracts](review-provider-pilot.md)
preserve the Brainbase integration plan, global knowledge behavior, word identity,
automatic ingestion, failure visibility and the newly observed sync prerequisite.

## Agreed behavior

Savi owns a dynamic knowledge database, seeded once from frozen Anki evidence and
explicit confirmations. Anki is not an ongoing authority. A deliberate subtitle
hover identifies interest in that sentence. Savi checks contextual vocabulary
against recorded knowledge and inferred familiarity, then admits likely useful
learning targets with source sentence and available audio context. If everything
is covered or likely familiar, it adds nothing. A missing record alone does not
justify admission. Background preparation alone does not admit practice. The inference policy is implemented in the draft; learner calibration remains unverified.

Conjugations such as 食べる and 食べない share a lexical identity. Auxiliary endings
such as ました do not create arbitrary vocabulary targets. Compounds such as 食べ物
remain distinct. Explicitly confirmed families, including つなぐ / つながる, share
the confirmed meaning scope without merging unrelated senses. Marking something
known must affect every relevant Savi surface and future decision. Listening
difficulty remains separate from meaning knowledge.

## Consolidated implementation plan

This is the September 30 build order, incorporating the learner-model decision
after the Brainbase pilot. The component table below records the existing draft;
the implementation evidence below distinguishes source changes, installed clients and production rollout.

### 1. Restore trustworthy sync

Diagnose the observed authorization error, token refresh and native-shell session
handoff. Preserve queued encounters and engagement. Recover with idempotent upload
and acknowledgment; verify both server acceptance and local outbox drain. Test
offline use, expired sessions and restart without interrupting capture. Transcript
consent remains separate from ordinary event authentication.

### 2. Complete the shared knowledge service

Import the prepared baseline once with provenance, an import ID and deduplication.
Keep confirmations, prior-study evidence and inferred familiarity distinguishable.
Savi owns subsequent updates; there is no recurring Anki dependency. Maintain
append-only learner actions, a current projection and an account revision. Known
and Learn this actions affect every relevant selector, list and device, with undo.
A new explicit learning request can override an earlier confirmation. Map legacy
cards without losing ratings, schedules, source context or listening goals; hold
ambiguous mappings for inspection.

### 3. Improve Japanese identity and meaning coverage

Normalize inflections and spelling variants; exclude auxiliaries, caption noise
and speaker labels from vocabulary admission. Preserve compounds and idioms.
Honor explicitly confirmed families such as つなぐ / つながる without merging all
related verb pairs. Define compatibility across dictionary upgrades. Cover ordinary
overlapping meanings such as the pilot's uses of 立派: different dictionary glosses
alone cannot justify another review. Require contextual evidence for a genuinely
different learning target.

### 4. Add the learner model and hybrid admission policy

Estimate missing-record familiarity using demonstrated vocabulary, prior study,
meaning-review outcomes and contextual meaning. Frequency data is optional and
must not exclude unfamiliar vocabulary because it is rare.
Level is a prior, not proof that every easier word is known. Passive exposure is
weak evidence; absence of hovering is not mastery. Store predictions separately
from observations, with reasons, input knowledge revision and model/policy version.
Never turn a prediction or skipped review into evidence of a correct answer.
AI confidence is not a calibrated probability; evaluate against learner judgments
before selecting admission thresholds. Assess utility separately from familiarity.

| Evidence and intent | Admission behavior |
|---|---|
| Explicitly known in the covered meaning | Suppress matching automatic meaning review. |
| Strong study or successful meaning evidence | Usually suppress; retain provenance and allow correction. |
| Missing record but likely familiar | Skip automatic review; keep a reversible inferred status. |
| Insufficient evidence either way | Defer automatic admission; offer occasional optional checks. |
| Likely unfamiliar, useful and in a deliberately hovered sentence | Admit within deduplication and daily limits. |
| Explicit Learn this action | Schedule requested practice regardless of frequency or inferred level. |

Start conservatively with a smaller relevant queue. Leave skipped words selectable
for learning. Offer small optional calibration batches, including skipped words
to detect false familiarity, rather than a mandatory exhaustive vocabulary test.
Tune using both unnecessary reviews and missed useful words. Confirmed meaning
knowledge does not automatically suppress a distinct listening exercise.

### 5. Prepare content automatically

Register captures, imports and completed transcriptions at ingestion, using the
native durable outbox or a cloud transaction. Reconcile filesystem/outbox gaps.
Analyze available text in bounded background batches with dialogue context, source
revisions and captured audio ranges. Preloaded subtitles do not imply watched time.
Separate reusable linguistic analysis from per-user familiarity estimates; a
knowledge correction should not require reanalyzing every sentence. Invalidate
affected estimates and caches by revision, and recheck current evidence at admission.
Hovers use prepared data and indexed lookups, with priority work for uncached lines.
Playback remains responsive; unfinished analysis must not publish guessed targets.
Reuse PostgreSQL jobs with leases, bounded concurrency, idempotency, provider-wide
budgets and reserved hover capacity. A vector database is not required.

### 6. Enforce provider contracts and show failures

Accept only validated structured results with allowed identities and source quotes.
Use supported schema output or bounded format repair followed by full validation.
Structural validity and semantic correctness need separate checks. Selectively
verify uncertain coverage in fresh context; invalid results must not create cards.
Compare direct providers and Brainbase on the same cases for accuracy, latency and
final attributable cost. Brainbase adoption is conditional, not a prerequisite.
If selected, implement asynchronous submit/status/result/cancel, durable remote IDs
and timeout reconciliation before resubmission. Fix fallback billing and test the
actual output allowance. Show content-wide sync, queue, processing, partial, ready
and needs-attention states. Distinguish an empty useful result from failure or a
daily cap. Retry transient errors with bounded backoff; surface auth/billing errors
and stalled workers without blind repeated retries.

### 7. Evaluate and release in stages

Build a representative evaluation set: common missing-record words, ordinary sense
overlap, inflections, compounds, confirmed families, idioms, noise and genuinely
unfamiliar vocabulary. Keep private learner evidence out of public fixtures. Compare
the hybrid policy with the missing-record rule on held-out learner judgments.
Measure false admissions, false familiarity, deferrals, global update latency,
preparation latency and final cost per episode. Set numerical release targets from
measurements, not invented confidence percentages. Run proposed admissions without
publishing first. Test restart, duplicates, stale revisions, concurrent Known
actions, provider outages and malformed output. Verify desktop and physical-phone
flows, audio context and legitimate empty reviews. Provide a kill switch that
pauses admission without deleting knowledge or learning history.

Release through a user-merged PR and the repository workflow. Verify deployment,
schema migration, one-time import, historical reconciliation and feature enablement
as separate operations. Previews share production data.

## Component breakdown

| Component | Required behavior | Verified draft status / remaining gap |
|---|---|---|
| One-time vocabulary baseline | Preserve source provenance and explicit confirmations | Private payload prepared: **1,438 records = 26 word/expression confirmations + 1 explicit family confirmation + 1,411 established prior-study records**. These are not 1,438 personally confirmed distinct words. Not imported into production. |
| Japanese identification | Resolve forms, compounds and contextual senses | Lindera/IPADIC and JMdict candidates, source validation and auxiliary filtering implemented. Unsupported slang and ambiguity can defer. Dictionary upgrade identity compatibility remains a release concern. |
| AI interpretation | Choose only supplied identities and supported source quotes | Constrained output plus server validation implemented. A second assessment handles potential re-teaching conflicts; it uses the same provider chain, not necessarily a different model. |
| Learner model | Estimate missing-record familiarity without inventing confirmed mastery | Draft distinguishes inferred familiar, uncertain and unfamiliar, stores rationales with analysis, and supplies a bounded learner-evidence sample. Predictions never become confirmed knowledge. Real learner calibration remains pending. |
| Durable processing | Resume after restarts and prioritize actual hovers | PostgreSQL jobs, leases, fencing, bounded retries and hover priority implemented. Three preparation lanes and one hover-reserved lane now share a PostgreSQL-enforced global four-job bound. |
| Automatic content ingestion | Prepare new content without opening it | Native shell now reconciles saved Japanese library sidecars without opening Review, retries failed uploads, and replays safely after restart. Covers captured/imported/transcribed sidecars available through the daemon library. Versioned source manifests now stage complete snapshots before activation, reject stale replacements and fence retired workers. Cloud-only ingestion remains a separate source-hook gap. Requests contain at most 100 lines, not 100-line AI inference. |
| Knowledge-aware admission | Check current evidence and familiarity immediately before publication; prevent duplicates | Current coverage checks, hybrid familiarity, daily limits, explicit Learn override, and cross-cue point deduplication implemented. Optional candidates are selectable in Review. |
| Global known-word propagation | Update every relevant screen, device and selector | Known/Learn/Undo actions update Review vocabulary, shared word actions and account revision atomically. Review polls every 15 seconds across devices and updates locally immediately. The one-time baseline now overlays cloud word buckets, glosses, target selection and legacy comprehension queues; current word-level taps feed Review back through the same evidence. The overlay is revision-cached, isolated from persisted study history, and checked across server instances. The newer Reading integration now ignores recurring Anki snapshots after import and honors current Savi corrections (six API tests pass in the integration checkout). Offline-only daemon projection convergence remains unfinished. |
| Failure visibility | Explain each episode's progress, failures and legitimate empty result | Full stored-job aggregates by episode/status and account-wide retry now supplement recent activity. Ambiguity is deferred separately. Native upload diagnostics and a shared worker heartbeat now surface service outages separately from job failures. A content-free uptime endpoint and deployment smoke check are implemented; production monitor creation and notification-channel verification remain release steps. |
| Historical review migration | Reconcile old targets without losing schedules/actions | Explicit reconciliation queues legacy cues and holds scheduled legacy cards as candidates, retaining their grades. Exact single-word matches gain canonical IDs; ambiguous mixed targets remain available for inspection. No production migration has run. |
| Cross-source coverage | Use the same pipeline for captures, imported text and finished transcriptions | Daemon-library sidecars share native preparation. Cloud-only sources and the newer reader integration require their own arrival hooks. |
| Release and verification | Real-content evaluation, failure testing and phone QA before cutover | Local regression/smoke tests recorded below. PR #79 is draft/unmerged; the new backend and baseline are not live. |

## AI providers: checked with live synthetic requests

Read configured production credentials without printing them. Sent only a
synthetic music-caption sentence with the review JSON schema; no learner content
or database writes. Checks ran September 30 around 19:02 UTC. Availability and
balances can change; this is a point-in-time result.

| Route | Requested model | Result |
|---|---|---|
| Anthropic | `claude-opus-5` | HTTP 200; correct structured response with a 2,048-token output allowance. |
| OpenRouter | `google/gemini-3.1-pro-preview` | HTTP 402 at 2,048 tokens: insufficient credits. A 512-token diagnostic passed with correct structured output, establishing that the key/model route works at that smaller allowance. |
| Direct Google | `gemini-3.1-pro-preview` | HTTP 402 at both allowances. Provider explicitly reports depleted prepaid credits. |

The draft review-analysis path requests up to **8,192 output tokens**. The probes
are credential/route checks, not full production-budget or accuracy tests. Do
not count the two billing-blocked routes as operational fallback capacity.
Restore billing and test each route at the actual configured allowance and with
representative outputs. Do not shrink the allowance solely to make a health
probe pass. The chain shares an 80-second overall deadline. The implementation now allocates
the remaining time among remaining routes; synthetic tests pass, but actual-limit
fallback verification still requires restored billing.

## Next implementation slice: content arrival to visible readiness

1. **Create a durable content-ready record at ingestion.** Capture finalization
   (including transcript-only success), imports and completed transcriptions
   register account, source, content ID, transcript revision, analyzer version,
   cue IDs, source positions and media availability. The unique content/revision
   identity prevents duplicate scheduling. Process eligible ingested content
   under the user's background-analysis setting, not an unseen media catalog.
2. **Use the existing authenticated native sync architecture.** The daemon stays
   credential-free. Save its content-ready event in the local SQLite outbox; the
   desktop native shell uploads it without depending on an open Review webview.
   Cloud-owned imports can save content and enqueue work in one database
   transaction. Reconcile capture files against the outbox after interruptions
   where file persistence and SQLite cannot be atomic. Drive upload alone is not
   a cloud trigger: the current cloud Drive API brokers tokens, while the client
   uploads files, so content registration must be explicit.
3. **Track lifecycle by content, not by a recent-job sample.** Record complete
   cue counts, analyzed counts, ambiguous/skipped/failed counts, revision,
   last progress, next retry and media availability. Distinguish no transcript,
   waiting for sync, queued, processing, ready, partial and needs attention.
   Analysis completion and review admission are separate; a fully known episode
   or an exhausted daily admission allowance is not a processing failure.
4. **Bound background work.** Add measured concurrency and per-provider rate and
   spending budgets; preserve capacity for hovers. Load-test a real episode and
   measure completion time, tokens and cost. Evaluate small context-preserving
   inference batches against per-line extraction before adopting them. Skip
   unchanged revisions and deterministic non-vocabulary lines. Never skip
   contextual sense analysis solely because surface text resembles a known word.
5. **Finish global knowledge propagation.** Route all relevant consumers through
   the same vocabulary service. Increment an account knowledge revision on
   confirmation; refresh cached lookups and open screens on all devices. Keep
   the server's last-moment coverage check. Re-key historical reviews without
   resetting rating/scheduling history. Preserve explicit family confirmations.

Before a device has synced local text, the cloud cannot process it. If Savi is
fully quit or the device is offline, the outbox waits. Once the cloud accepts
the content, processing should continue with the laptop closed. Automatic start
does not guarantee that a long episode finishes before an immediate open.

## Worker choice

**For the next vertical slice, reuse the existing PostgreSQL worker.** Add the
missing ingestion, status and failure contracts before introducing a second
queue. Its current deployment proposal uses a minimum running instance with
unthrottled CPU; account for idle compute cost. Increasing concurrency requires
global provider limits, not just more independent worker loops.

**Evaluate Cloud Tasks before broad rollout if burst load or idle cost warrants
it.** A private authenticated Cloud Run handler can process bounded jobs in an
HTTP request and acknowledge only after durable completion. PostgreSQL remains
the source of truth. This adds infrastructure and does not replace semantic job
state, deduplication or knowledge checks.

If adopted, use a transactional database outbox for dispatch plus a scheduled
reconciler for jobs missed between database commit and queue submission. Choose
one owner for transient retries rather than stacking queue retries on the current
database retry loop. Keep fenced leases and idempotent publication: Cloud Tasks
can deliver duplicates and does not promise ordering. Reserve hover capacity
with explicit queue/dispatcher policy. Send opaque job IDs, not account bearer
tokens, in task payloads; authorize the service caller and load the account from
the stored job. These changes are proposed, not implemented.

## Failure behavior the user should see

The draft already retries failed jobs up to five attempts, with a four-minute
lease for reclaiming interrupted work. This handles some interruptions, but
currently groups different error types too broadly.

| Failure | Required handling | User-visible result |
|---|---|---|
| Offline device / upload pending | Retain local outbox and resume sync | “Waiting to sync” |
| Timeout, 429 or temporary provider outage | Bounded backoff with jitter; respect retry guidance; healthy fallback | “Retrying”; last progress and next retry available |
| Exhausted credits, invalid credentials or access denied | Record provider-specific reason; stop blindly repeating permanent failures; alert operator | “Analysis paused — service needs attention”; do not imply learner error |
| Worker crash / lost lease | Reclaim safely; reject stale completion | Progress resumes without duplicate cards |
| Unresolved Japanese interpretation | Preserve source and deferred decision | “Some lines need more context”; do not label the words unknown |
| Retry budget exhausted | Preserve useful partial results; manual retry after repair | Persistent content status and Review badge; one useful notification rather than one per retry |
| No uncovered targets | Complete successfully without admission | “No new vocabulary from your hovered lines” |

Operational monitoring should include oldest pending age, last worker progress,
content completion ratio, terminal failures by stage/provider, billing/auth
errors, token usage and duplicate publication attempts. An alert must detect a
worker that stops processing entirely; a failed-job count alone cannot do that.
Do not put subtitle text, secrets or account tokens into diagnostic logs.

## Verification and rollout

Already recorded for the implementation draft: 714 shared UI tests; 44 focused
cloud integration tests; 178 cloud library tests across the full run and focused
repair rerun; three baseline-converter tests; six real-provider synthetic cases.
The six cases caught and led to a fix for ました being misidentified as 真下. They
are not a Japanese accuracy benchmark. Synthetic UI checks cover immediate known
suppression, reload persistence, compound separation and repeated-hover dedup.

Next acceptance checks:

- New capture is prepared with Review never opened; cover transcript-only capture,
  imports and transcription completion through their supported source adapters.
- Offline save, app restart and sync resume do not lose or duplicate work.
- Kill/restart a worker, expire a lease, redeliver an event and change a transcript
  while its earlier revision is running; no stale or duplicate publication.
- Inject 401/402/429/5xx, malformed output and timeouts. Verify retry ownership,
  truthful user status, operator alerting and recovery without losing history.
- Force each provider alone, then force primary failure to exercise the actual
  fallback chain within its deadline and actual output allowance.
- Mark a word known while another device reviews it and while analysis is running;
  verify all consumers converge and no new matching meaning practice is published.
- Evaluate representative real subtitle cases, ambiguous expressions, inflections,
  compounds, family coverage and zero-target episodes. Measure false admissions,
  missed useful targets, deferrals, preparation latency and cost per episode.
- Run desktop and physical-phone flows, including audio context. Phone verification
  remains pending; a connected Pixel 8 was observed during the latest local check.

PR [#79](https://github.com/Savi-Languages/savi/pull/79) remains draft and unmerged.
The desktop client was integrated and installed locally over 0.78.3; capability
gating keeps the new mode disabled against the existing production backend.
Backend release, schema migration, baseline import, historical reconciliation and
enablement are separate steps. Production release must follow a user-merged PR
and the repository deployment workflow. Preview databases are shared production
databases and are not mutation-test environments.

## Research references and limitations

- [Cloud Run: executing asynchronous tasks](https://docs.cloud.google.com/run/docs/triggering/using-tasks): authenticated delivery and completion acknowledgment.
- [Cloud Tasks queue configuration](https://docs.cloud.google.com/tasks/docs/configuring-queues): dispatch rate/concurrency and retry controls.
- [Cloud Tasks limitations](https://docs.cloud.google.com/tasks/docs/common-pitfalls): duplicates, no execution-order guarantee and overload behavior.
- [Cloud Run billing settings](https://docs.cloud.google.com/run/docs/configuring/billing-settings): background CPU and instance billing tradeoffs.

Research traced capture finalization, native cloud sync, Drive upload ownership,
the preparation caller, worker, provider adapters and Review status UI. Newer
reader code exists in the local integration branch and needs dependency
coordination; this document does not claim those hooks exist on this draft's
base. An external Claude CLI architecture critique was attempted but timed out;
independent critique is unavailable, not passed. No backend deployment, production
baseline import or production database mutation was performed for this research.

## September 30 implementation continuation

This is still a draft, not an assertion that every rollout acceptance check passed.
The code now adds native library reconciliation, hybrid familiarity admission,
explicit Learn and Undo known controls, atomic shared-word events, knowledge
revision 0027, full queue counts/retry, safe historical identity linking, and an
optional Brainbase managed-thread adapter. The adapter persists create intent and
thread receipts under a fenced lease, stops on uncertain submission, polls without
spending the retry budget, and permits at most ten retained starts/account/hour.
It remains disabled unless explicitly configured. API credentials were not found
in the inspected environment files; the browser login is not API authentication.

The native reconciler deliberately uses saved sidecars as its retry source. It is
not the proposed daemon SQLite content outbox. Drive reclamation now waits for
preparation acknowledgment (or an explicit disabled preference); offline requests
retain verified local files and show a waiting message. Manual file deletion can
still remove the retry source. Cached summaries avoid repeated reads/uploads; successful
cloud acceptance is recorded in process memory and safely replayed after restart.
At the time of this slice, transcript manifests, deletion/revision fencing and proactive service-health alerts were unfinished; the continuation entries below supersede that status. Keep those release requirements visible.

Independent Claude critique was attempted again with read-only tools but exceeded
55 seconds. No independent critique is claimed. Phone QA is pending because ADB
currently reports no connected device. Live Brainbase API tests remain pending
an API credential. Production baseline import and rollout remain behind the
user-controlled PR merge and repository deployment workflow.


### Local checks for this continuation

- 23 pipeline tests passed with the PostgreSQL feature enabled against an isolated
  loopback database, including both PostgreSQL contracts; no production DB writes.
- 179 cloud library tests, 56 desktop TypeScript tests and 16 native desktop tests
  passed. Desktop typecheck and frontend production build passed.
- The shared UI run had 717 passes and one timing failure in ImmersionStudio;
  that existing test and the preparation tests passed with one worker on rerun.
- Synthetic browser checks verified Known suppression, compound separation,
  Undo restoring queue count, and reload persistence. This is not a real-provider
  accuracy test, an audio acceptance test, or physical-phone verification.
- Local preparation failures now surface in the desktop status banner, while
  Drive keeps acknowledged uploads locally until preparation is accepted.


### Installed-app verification and final local checks

The final shared-UI run passed **719 tests** with bounded parallelism. A subsequent
backend-compatibility regression passed with all **22 WatchingReview tests**.
The three baseline-converter tests and 16 native desktop tests also passed.
Synthetic UI verified optional vocabulary remains unscheduled until Learn this.
An optional candidate incorrectly displayed a future review date; that was fixed.

Normal installed-app testing caught a startup panic: a task launched with
`tokio::spawn` during Tauri setup had no current Tokio runtime. It now uses
`tauri::async_runtime::spawn`. The failed build was replaced with the previous
working app while rebuilding. The corrected integrated **0.79.0** build was
installed with local ad-hoc signing and a recoverable backup, launched, and its
`/v2/info` verified **0c0b8d248715**. Re-listen showed all 18 shows and three Gate24
recordings; the existing Reading library remained available. Review loaded the
existing production queue. The new background mode is correctly unavailable until
backend release, and Learn/Undo controls are gated on backend support as well.

Opening the installed Review screen also invoked the user's already-enabled
legacy extra-discovery preference. This was ordinary app behavior against the
current backend, not a synthetic test or activation of the new pipeline. No
manual production grades, baseline import or schema migration were performed.
Do not describe installed-app QA as proof that no ordinary app sync/request wrote
to production. The old authorization warning was observed before replacement;
restart alone is not proof that every expired-session recovery case is fixed.

Repository test workflows were dispatched without deploying. The most recent
observed run remained queued with no jobs assigned; this is not CI pass evidence.
Phone and live Brainbase API acceptance remain blocked on device/credentials.
The engineering gaps in the component table remain open; the full requested
implementation and release are not complete.


### Shared knowledge continuation

The cloud word projection now incorporates the baseline and explicit Savi
corrections. Known forms affect glosses, word buckets, target picks and legacy
comprehension sessions. Production-direction practice remains independent. A
single indexed revision read invalidates the bounded overlay cache across server
instances; reading all vocabulary and normalizing forms happens on cache misses.
The persisted event fold, exposures, grades and original learning dates remain
unchanged. Imports do not receive invented “learned today” credit.

Generic Japanese Known/flag/mining actions also feed Review. Only the latest
explicit action per lemma is used, with timestamp/UUID ordering; Anki seeds and
passive encounters cannot manufacture a fresh correction. Review actions take
part in ordering while retaining their meaning scope. PostgreSQL reads vocabulary
and corrections in one repeatable-read snapshot, and publication uses the same
user transaction lock as corrections. Migration 0028 adds a partial index only.

Cross-instance HTTP testing exposed another form bug: glossing treated 食べない
as untokenized because the analyzer emits 食べ + ない. It now joins adjacent
auxiliary tokens from the original sentence while retaining compound identities.

Validation: 26 pipeline tests passed against isolated PostgreSQL (three database
contracts), 83 API tests and eight target tests passed, and both projection tests
passed. The cloud library full run passed 180 tests before the additional cache
regression; that new regression passed separately. Seventeen core bucket tests
passed. These cloud changes are not deployed and do not expand the installed
0.79.0 app's backend capabilities. Outstanding source lifecycle, operator alerting,
provider credentials, calibration and phone gates remain explicit above.


### Worker-health continuation

Migration 0029 stores a monotonic, content-free worker heartbeat. The separate
`/v2/review-worker/health` endpoint returns 503 for absent/stalled workers or
unavailable storage, even if the HTTP process itself is alive. Review shows the
service warning outside collapsed preferences. A five-minute heartbeat timeout
is longer than a normal job lease; it proves at least one loop is alive, not that
every provider is healthy. The deployment workflow now checks worker health and
rejects manual production dispatch from a feature branch. No deployment was run.

The health HTTP regression and 23 WatchingReview tests pass; shared UI typecheck
passes. Production uptime monitoring and actual alert delivery require the merged
backend and a verified operator notification channel; the runbook is in
`docs/operations/review-worker.md`.


### Source lifecycle continuation

Migration 0030 adds account-scoped source manifests. Native, player/library and
Drive-handoff uploads stage batches of up to 100 cues, then commit the complete
ID set with an expected source revision. A lost response can replay the same
snapshot; a stale different snapshot receives 409. Native revision metadata is
atomically persisted without tokens or transcript text. Existing library sidecars
remain the durable retry source; this is not a new SQLite transcript-copy outbox.

Replacing/deleting a source retires unreferenced old analyses and fences their
leases. Existing practice with retired context is hidden, without deleting grades
or schedules. If a fresh hovered context supports the same learning point, the
source fields are refreshed while its identity, actions and due date remain.
Another active analysis of the same cue (including a newer policy version) keeps
that cue valid. Explicit episode deletion records a server tombstone before media
removal when the account uses the new review system. Therefore such deletion
requires cloud acknowledgment; arbitrary filesystem deletions and logged-out local
cleanup do not currently send a tombstone. Do not infer those cases from absence
in a library listing, because normal Drive cleanup also removes local files.

Source cursors are intentionally conservative: losing a cursor while also editing
a source can produce a conflict needing explicit source reconciliation. An older
snapshot must not be silently adopted. Staged and retired jobs are protected from
cache eviction; the 10,000-job account bound can therefore require operator
retention work for a large library. This is surfaced as a queue error, never a
silent discard of learner history.

Validation: all 723 shared UI tests passed; 17 native desktop tests passed,
including atomic revision-file replacement and restart recovery. The source
contract passes in memory and PostgreSQL: staged uploads, stale-worker rejection,
replay, account separation, changed context, retained schedules and deletion.
Full isolated pipeline tests and fresh-database migration are recorded at closeout.
Cloud-only upload/reader arrival hooks, offline-only word projections, provider
calibration and rollout acceptance remain beyond the completed captured-source
path and must not be described as implemented.

### Context-only source corrections

Analysis identity now includes dialogue context and the audio end boundary. A
hover resolves the committed cue by account, episode, start and exact text, so its
shorter context window reuses preparation. Staged edits cannot replace the active
snapshot. Committing changed context retires earlier analyses and hides their
practice until the replacement validates it; a differently contextualized hover
cannot revive a deleted cue. Source retirement remains independent of analyzer
version. In-memory and isolated PostgreSQL contracts cover these cases; all 29
pipeline tests passed, followed by both strengthened context tests.

### Provider failure handling and native integration

The strong Review chain now distinguishes configuration/auth/billing failures
from transient transport/rate/server errors. All-permanent failure stops the job
for operator repair, with route/status codes but no raw provider response; a
recoverable route keeps bounded retry behavior. Review requests divide the
remaining deadline among remaining configured routes so the last fallback has
an allowance. Empty dictionary-bound lexical candidate sets complete locally
without a billed inference. These changes have synthetic transport/store tests;
new actual-limit live fallback verification still requires working billing.

The integration checkout additionally removes legacy Anki reads from Reading
following Savi's one-time import and makes current Savi corrections authoritative.
Its six Reading API tests and 99 mobile tests pass. This patch depends on the
newer unmerged Reading/mobile source and is not part of the standalone #79 diff.
Savi 0.79.0 (`309ae2348dfd`) is installed at `/Applications/Savi.app`; Reading
and all 18 shows remain available. The same client source was installed over the
normal Pixel app with `adb install -r`, retaining its data and an APK backup.
The Pixel is connected but locked; hands-on phone/audio acceptance remains
unfinished. A separate native QA APK is prepared against a loopback-only synthetic
backend; it contains no account credentials and cannot reach production.

### Daily work bounds

Added durable account/global analysis-start allowances (migration 0031), with a
quarter reserved for hovers. Defaults are 200/account/day and 1,000/global/day;
operators can lower or raise them within a 0–10,000 bound. Exhaustion retains work
until the UTC reset and is visible separately from empty/failed episodes. A
hover wakes a source waiting on the smaller background allowance. Retries count
as starts; same-lease replay and polling an existing Brainbase receipt do not.
This bounds starts, not invoice dollars or measured token use. Actual episode
throughput/cost calibration and provider billing caps remain release work.

The latest fresh isolated PostgreSQL suite passed 32 pipeline tests. Follow-up
contracts cover reserved hover allowance and waking a budget-waiting source.
The shared Review/preparation UI subset passed 30 tests, including limit text.

### Registration/hover race closure

Hover identity resolution and queue promotion now share the same account lock as
source commits. A full snapshot transfers earlier hover interest to its current
context and retires every unreferenced variant for that episode, including jobs
created before initial source registration. Tombstones also reject a delayed,
previously unseen cue. Cache eviction cannot remove jobs referenced by a source
manifest. Memory and PostgreSQL contracts exercise these cases; the complete
pipeline suite now contains 34 tests.


### Verified handoff — September 30, 2026, 10 p.m. PDT

Draft [PR #79](https://github.com/Savi-Languages/savi/pull/79) contains the captured-
episode pipeline through source commit `0580e347a`. It is open and unmerged;
GitHub reported no completed PR checks at this handoff. No production backend
release, baseline import, historical reconciliation or feature activation ran.

The final isolated PostgreSQL run passed all **34 pipeline tests**, including
seven database contracts, on a newly migrated local database. The final API and
legacy-selection run passed **84 API, 22 watch-review and seven watch-selection
tests**. Earlier broad cloud/UI results remain recorded above and are not claimed
as reruns at this final source revision. The latest focused shared Review and
preparation run passed 30 tests. No synthetic learner mutations used production.

The integration source `c12f41694e06` built successfully for desktop and Android.
The signed desktop bundle is installed at `/Applications/Savi.app`; its live
`/v2/info` reports **0.79.0 / c12f41694e06**. Native UI checks confirmed Re-listen's
18 shows, episode Review loading, and the existing Reading library. This is a
client compatibility check against the current backend, not end-to-end proof of
the unreleased pipeline. Opening Review still follows existing production
preferences, including enabled legacy extra discoveries, until cutover.

The normal Pixel package `com.savilanguages.mobile` was updated in place to
**0.79.0 / 79000**, last-update time 21:57:42, preserving app data. A separate
loopback-only synthetic QA package is also installed. The phone remained locked;
installation is not hands-on acceptance or audio verification. Desktop bundle
and original Pixel APK backups are retained under `~/.codex/app-backups/`.

Integration-only commits `ced002765` (Reading knowledge authority) and `22df699d3`
(native QA harness) depend on newer, unmerged Reading/mobile code. They are saved
on `codex/review-local-app`, not included in standalone #79. The Reading dependency
PR #72 is still open against `codex/native-mobile`; coordinate those changes
without claiming that #79 alone lands them.

Remaining engineering: cloud-only/Reading ingestion hooks, offline-only knowledge
projection convergence, source-cursor conflict recovery/retention UX, dictionary
identity upgrade policy, and representative learner/cost calibration. Remaining
external/release checks: live Brainbase API credentials; fallback billing at the
actual 8,192-token allowance; physical-phone interaction/audio; CI; dependency
landing; a user-merged PR and repository deployment; verified operator alerts;
then the one-time baseline and historical migration. Request-start allowances do
not constitute measured token costs or a dollar spending cap.


### Physical Pixel follow-up — October 1, 2026

The unlocked Pixel exposed a missed local delivery issue: the normal 0.79.0 APK
had been built without the public Supabase account configuration and showed a
configuration error. Rebuilt using the existing public configuration and installed
in place without clearing data. APK SHA-256:
`9159743a52b7e9a1be80038eace33c4b3b9ecb8feb626337c1b4583f52361dc2`.
Integration commit `800681e80` now rejects ordinary mobile bundles missing the
public auth/API configuration; explicit isolated QA builds remain supported.
All 104 mobile tests passed, and a deliberately unconfigured normal build failed
before bundling as intended. This fix belongs to the newer mobile integration,
not the standalone #79 source tree.

On the physical phone, the isolated QA app displayed two due items and one
optional candidate. Selecting Learn this moved that candidate into practice
(three due items), and the episode session opened. Playing the first review clip
created an Android native media session owned by `com.savilanguages.mobile.qa`;
it returned to PAUSED at 3,179ms for the 1,000–3,000ms fixture range, with no native
session error. This verifies the native-engine path and observed stopping, not
subjective speaker quality or live-provider selection accuracy.

The USB device then disappeared from ADB. The user authorized direct ADB taps and
swipes for the remaining tests, but the resumed device check still found no
connected devices. Known/Undo, answer/rating, replay controls, reopening persistence,
and startup of the corrected normal app remain pending. Earlier installation-only
claims must not be interpreted as a complete physical-device acceptance pass.
Only isolated synthetic learner data was mutated by these Review interactions.


### Capture diagnostics and Pixel continuation — October 2, 2026

Durable capture diagnostics were implemented on the separate
`codex/capture-diagnostics` branch (commit `3c66f68d4`, pushed), then applied to the
local app integration as `0bbb36ae0`. This is separate from the Review backend
release. The journal lives in `<library>/.diagnostics/capture.jsonl`, with one
rotated predecessor, and survives capture/take cleanup. It records operation IDs,
build identity, origin, stage, error tails, successful rebuild sizes/durations,
and local cleanup requests. No audio/subtitles are copied or uploaded. See
[capture diagnostics](./capture-diagnostics.md) in the diagnostics/integration
worktree for the contract and limits.

Verification: the durable-failure regression failed before implementation;
503 daemon tests passed with the development FFmpeg (3 ignored). Six focused
checks passed with the installed bundled FFmpeg, including a real corrupt-audio
failure whose journal survives take deletion. A broad bundled-FFmpeg run hit two
pre-existing WebM fixture encoding failures and subsequently stalled; it was
stopped, not counted as a pass. The normal-identifier 0.79.0 desktop app built
successfully from integration commit `0bbb36ae0`. Installation and installed-app
failure injection remain pending because the existing daemon reports an active
recording (`netflix_81310455`). The current installed daemon remains `c12f41694e06`.
No production release, merge, or traffic change was performed.

On the connected physical Pixel 8, the existing isolated QA APK reached the real
in-memory Rust Review pipeline. Marking 食べる known removed it from the active
server result and advanced the UI to 食べ物. Undo restored 食べる; 食べ物 remained
separate. The 食べ物 4–6 second audio clip reached Android's native media session,
which paused at 6083 ms with error=null. Server snapshots and a screenshot are
saved under `/tmp/savi-review-phone-20261002/`.

A phone call became active during the replay/answer tests. Interaction was paused;
the UI had shown Loading audio, so replay is not counted as passing. Remaining:
repeat replay/pause after interruption, save a rating, verify reopening preserves
Known/rating changes, and confirm corrected normal-app startup/library. The
synthetic QA data is not production vocabulary evidence.

### Installed diagnostics and completed Pixel continuation — October 2, afternoon

This supersedes the installation/device blockers in the preceding entry. After
capture state became empty, the normal desktop app was backed up, replaced and
relaunched. `/v2/info` confirms `0bbb36ae056b` / 0.79.0. A synthetic empty capture
returned a missing-subtitle failure and produced a durable `finish_failed` entry
with origin, stage, attempt ID, build identity and exact error. That journal
remained after moving the owned test capture out of the library. File mode is
0600. Evidence is retained in `.test-runtime/capture-diagnostics-installed/`.
The original Gate failure remains unexplained; this installs future evidence
collection, not a retroactive root-cause fix.

Phone QA found and fixed two additional native replay defects: retiring the
service during clip replacement, and a repeated pause/timeupdate feedback loop.
Three repeated native replays, boundary stopping, manual pause, rating,
known-word persistence after reopening, and optional candidate admission now
pass on the connected Pixel. The regular mobile app was updated in place and
its actual library and Review list loaded successfully. Details and exact APK
hashes: [mobile Review QA](./mobile-review-qa.md#physical-pixel-continuation--october-2-2026).

No production backend merge/deployment or baseline import occurred. The backend
release, baseline import and historical-card migration remain release work;
synthetic phone QA does not establish live provider accuracy or production
knowledge behavior.
