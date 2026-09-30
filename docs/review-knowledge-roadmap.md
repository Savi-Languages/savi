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
against current knowledge and adds eligible uncovered targets, with source
sentence and audio context. If everything is covered, it adds nothing. Missing
knowledge records mean uncovered, not proof of ignorance; the hover supplies the
interest signal. Background preparation alone does not admit practice.

Conjugations such as 食べる and 食べない share a lexical identity. Auxiliary endings
such as ました do not create arbitrary vocabulary targets. Compounds such as 食べ物
remain distinct. Explicitly confirmed families, including つなぐ / つながる, share
the confirmed meaning scope without merging unrelated senses. Marking something
known must affect every relevant Savi surface and future decision. Listening
difficulty remains separate from meaning knowledge.

## Component breakdown

| Component | Required behavior | Verified draft status / remaining gap |
|---|---|---|
| One-time vocabulary baseline | Preserve source provenance and explicit confirmations | Private payload prepared: **1,438 records = 26 word/expression confirmations + 1 explicit family confirmation + 1,411 established prior-study records**. These are not 1,438 personally confirmed distinct words. Not imported into production. |
| Japanese identification | Resolve forms, compounds and contextual senses | Lindera/IPADIC and JMdict candidates, source validation and auxiliary filtering implemented. Unsupported slang and ambiguity can defer. Dictionary upgrade identity compatibility remains a release concern. |
| AI interpretation | Choose only supplied identities and supported source quotes | Constrained output plus server validation implemented. A second assessment handles potential re-teaching conflicts; it uses the same provider chain, not necessarily a different model. |
| Durable processing | Resume after restarts and prioritize actual hovers | PostgreSQL jobs, leases, fencing, bounded retries and hover priority implemented. Worker currently processes one job at a time per instance. |
| Automatic content ingestion | Prepare new content without opening it | **Missing.** Current triggers run when an episode/player or Review library is opened. Requests submit up to 100 lines, but this is not 100-line AI inference. |
| Knowledge-aware admission | Check current knowledge immediately before publication; prevent duplicates | Implemented for the new review path, including daily admission caps and late knowledge changes. |
| Global known-word propagation | Update every relevant screen, device and selector | New Review path writes authoritative coverage and removes matching practice. App-wide consumers and revision-based cache invalidation are not yet unified. |
| Failure visibility | Explain each episode's progress, failures and legitimate empty result | Only a summary of the latest 100 jobs and a retry action in Review preferences exist. Content-wide aggregate status, proactive failure surfacing and operational alerts are missing. |
| Historical review migration | Reconcile old targets without losing schedules/actions | Not implemented. Existing legacy cards do not all have canonical learning-point IDs. |
| Cross-source coverage | Use the same pipeline for captures, imported text and finished transcriptions | Capture-specific preparation is implemented. Source adapters and newer reader integration remain work. |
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
probe pass. The chain also shares an 80-second overall deadline, so two slow
earlier providers can leave no time for the third; test and revise that budget.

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
