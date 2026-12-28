> **Historical evidence.** This report describes the review of PR #79 in October 2026.

# PR #79 independent review

Read-only Claude Code Opus 5.5 review of the feature diff and supplied source, October 11, 2026. This is a critique of a pre-final snapshot, not a readiness certificate.

# Adversarial review: PR #79 on top of #72 (read-only)

**Verdict: not acceptable to merge yet.** Two problems are proven from the supplied code and have small fixes (B1, B2). Three more need either a decision or one piece of evidence before merge (B3–B5). Your PG results (review contracts 37/37 and watch 25/25) were captured before the claim-budget and `0036` generated-column changes. Both the claim SQL and the progress SQL now depend on those columns, so treat PG as unverified until the retest finishes.

---

## Merge blockers

### B1 — An empty or partial manifest hides existing Review items and silently drops future hovers. **Proven.**
- **Where:**
  - `review_preparation.rs::cue_batch` and `reviewPreparation.ts::preparationLines` both drop cues that have no `sourceStartMs`, and cues that exceed 120 s or 4000 bytes.
  - If nothing survives, both clients still commit `analysisIds: []`. The native loop runs no chunks, so `ok` stays true. The web loop runs no iterations and goes straight to commit.
  - `PgStore::review_commit_content` then supersedes every job for that episode that no manifest references, including interested hover jobs.
  - `retired_ids` then hides every `watch_review` row for those cues, scheduled SRS items included.
  - After that, `review_enqueue` marks any new interested hover on this "managed" episode with no matching cue as `superseded`. `interest()` returns **HTTP 200** with `decision:"skipped"`, so the extension outbox treats it as delivered.
- **Trigger:** a legacy capture whose sidecar has no `sourceStartMs` (your own test `absent_source_times_and_wrong_languages_are_not_guessed` shows these exist) for an episode the user has already hovered. Enable background review and wait one native tick, or open Review on web. The episode's items disappear and later hovers are lost. The partial version hits any hovered cue that the filter removed.
- **Minimal fix:**
  1. In both clients, skip the commit when there are 0 lines.
  2. On the server, reject a non-deleted manifest with empty `analysisIds`.
  3. In `review_enqueue`, only supersede an unmatched interested hover when the manifest is `deleted`. Otherwise enqueue it normally.
  4. In the supersede `UPDATE` of `review_commit_content`, add `AND NOT interested` unless the manifest is a deletion.

### B2 — Non-Japanese hovers break when background review is on or a baseline exists. **Proven.**
- **Where:** `watch_review::save_inner`.
  - The `kind=="hover"` branch is account-wide. With `saviBackgroundReview` on, it calls `interest()`, and `valid_line` requires `lang=="ja"`, so the request returns 400.
  - With a baseline imported and background review off, every hover gets a 400 "paused" error, Spanish included.
  - Separately, `interest()` drops `screenshot_data_url` (`Job::new` clears it), so pipeline hovers lose their screenshot.
- **Trigger:** enable background review, then hover a Spanish subtitle.
- **Fix:** gate both branches with `&& b.lang == "ja"`. Store the screenshot under `screenshot_key` before calling `interest()`.

### B3 — Hover delivery semantics. **Missing evidence.**
- The paused-plus-imported path returns `400 bad_request`, and the comment claims "the existing client outbox retains this hover". Outboxes usually treat 4xx as poison and drop the request. B1's `200 skipped` is also a silent drop.
- **Needed:** the extension outbox's status-code policy. If it drops 4xx, change the response to a retryable status (409 or 503 with a reason code).

### B4 — "Undo known" puts the word into the learning box. **Proven; needs a product decision.**
- **Where:** `watch_review::word_action` maps `"learn" | "undo_known"` to `LearningAction::flagged`.
- **Effect:** undoing an accidental "known" tap now produces `latest_box_at`. In the generic fold and in `apply_decisions`, that makes the lemma `WordBox`. The word enters the Words box and comprehension sessions instead of returning to its previous state.
- **Fix:** add a neutral un-mark event kind in savi-core. It stays append-only, as a correction event. Or emit no word event for undo, and decide explicitly what generic Words should show. This needs a savi-core event change, which requires your sign-off.

### B5 — The one-time baseline can't exceed one request. **Proven server-side; client unverified.**
- **Where:** `bootstrap` caps a request at 5000 records. `review_import` returns `false` on every call after the first, because of the `review_baseline_imports` marker.
- **Effect:** a chunked import keeps only chunk 1, and the rest is lost for good. A full 5000-record body (up to 30 forms × 512 bytes each) is also likely to exceed axum's default body limit.
- Separately, the import does one `INSERT` per row inside a single transaction, and the `0034` trigger fires an upsert per row. That is roughly 10k statements in one request.
- **Fix:** an import-session ID with a finalize step, or raise the cap and use an `UNNEST` batch insert. Confirm what the client actually sends against your Anki deck size.

---

## High priority (fix or explicitly accept)

6. **The worker health check can report "healthy" while no jobs run.** **Proven.**
   - The heartbeat in `spawn_worker` is its own task, so `/health` stays healthy if lane tasks panic (a panic kills a `tokio::spawn` task permanently) or hang on a provider call.
   - Fix: each lane stores its last loop-start time in an `AtomicI64`. The heartbeat writes `seen_at_ms` only if every lane has looped within lease + margin.

7. **Leases aren't renewed. Needs evidence.**
   - The lease is 240 s, and the heartbeat doesn't extend it. `analyze` can make two sequential LLM calls (main pass plus verification).
   - If the timeouts on `ai::analyze_review` or `brainbase::step` add up to more than 240 s, another lane re-claims the job. That spends a second budget slot under the new lease, and the first result is discarded by the lease check in `review_finish`.
   - Needed: the provider timeouts. Fix: add a lease-renewal `UPDATE … SET available_at=… WHERE lease=$`.

8. **`providerRun` is never cleared. Proven, but the brainbase code wasn't supplied.**
   - `review_finish` keeps `providerRun`, and neither `review_retry` nor `review_retry_failed` strips it. Retries of a failed provider run therefore skip `review_reserve_analysis` entirely.
   - `provider_pending` resets attempts to 0, so a run stuck in pending is polled every 10 s forever.
   - Also: the verification pass is a second LLM call that the budget doesn't count, and it uses `s.ai` even when brainbase is selected, returning `provider_configuration` if `s.ai` is unset.

9. **Consent and privacy.**
   - `0035` backfills every existing Japanese Reading document for each user. Enabling the toggle then sends their whole Reading library to the LLM, but the toggle text only says "Analyze Japanese subtitles". Fix the wording or add a separate opt-in.
   - Superseded and failed jobs keep `line.lineText` and context after the user deletes a source. `retired_ids` needs those rows to exist, and I can't see a retention or purge job (the `review_retention_age` index exists, the code doesn't). Strip the text and keep a cue hash, or show me the retention code.

10. **Vocabulary egress loop. Proven, conditional on >20,000 entries.**
    - `knownVocabulary.ts::valid` rejects more than 20,000 entries, but `projection::buckets` has no cap. It includes every lemma from generic `marked_known`/`flagged`, which can be large after an AnkiConnect seed.
    - When the snapshot is rejected, `old` stays undefined, so every check after the 30 s throttle downloads the full map again.
    - Fix: apply the same cap or pagination on the server, or cache the revision even when the snapshot is rejected.

---

## Medium

- **Native retries re-upload whole transcripts.**
  - In `review_preparation.rs`, a permanent 409 (a deleted source still present on this device, or a divergent shorter commit) re-stages the full transcript every hour with no end. It also leaves `staged` rows behind, so the UI shows "waiting for the complete transcript upload" indefinitely.
  - `DefaultHasher` output isn't stable across Rust versions, so a toolchain change re-uploads the entire library. Use SHA-256, and park conflicted sources until their summary changes.
- **AI coverage claims persist into the learner's records.**
  - `review_reconcile` adds AI-chosen `coveredBy` sense IDs into confirmed records' `points`. That persisted inference then hides future items of those senses.
  - This contradicts the module doc ("Analysis never changes learner knowledge") and the prompt rule against persisting inferred mastery. Decide whether you want it.
- **One lock for all users.** `DeckCache::vocabulary_gate` is a single mutex, so one user's cold `review_all_knowledge` load blocks every other user's overlay on the per-subtitle-line `projections()` path.
- **Memory retention.** `knowledge_put` keeps both the base and the overlay Arc. That is up to 64 full projection clones plus 64 bases that may already have been evicted, with no byte bound.
- **Undocumented dependencies:**
  - The `learning_actions` insert in `watch_review_action` omits `seq`. Confirm the column defaults to `nextval(events_seq)`, otherwise these events never reach the fold.
  - That insert also skips `routes::ingest`, so other instances' deck caches only refresh when their 60 s TTL runs out.

## Low / SQL consistency
These all match on types, aliases and bind order. I checked the claim, finish, provider-run, progress and ingest SQL.
- The non-interested cap is `$n*3/4` in the claim and progress SQL but `.max(1)` in Rust's `cap`. They disagree when the limit is 1.
- `0036 episode_group` uses a regex that fails on document IDs containing `:`, while Rust's `episode_group` uses `rsplit_once`.
- The claim's `lease_exhausted` failure path writes no reason code. The in-memory store does write one.
- `0034`/`0035` use plain `CREATE TRIGGER/INDEX/TABLE/FUNCTION`, which isn't idempotent. That matters only if `migrate` isn't transactional per file.
- The STORED generated columns in `0036` rewrite the whole table under an exclusive lock. This is fine before deploy, but note it in the runbook.
- The UI's `serverRevision` isn't scoped to the account, so a revision string can collide across an account switch.
- The `prepare` lines omit `textTiming`. Confirm `SaveItem` defaults it to `"timed"`, or every batch fails `valid_line` with a 400.
- `retired_ids` and the claim CTE need supporting indexes (a cue expression index and a partial `status/available_at` index). Run `EXPLAIN` at 10k jobs per user.

---

## Review-specific correction outbox
**Not a blocker, provided the docs and UI state it as a limitation.** The code supports that:
- Corrections are idempotent. The action ID is reused per item and action until success.
- Nothing is applied optimistically. State updates only after the server responds.
- Errors are shown to the user.

The only loss is an un-sent correction if the view closes while offline. The data model can't be corrupted. Capture still never waits on the network, since corrections aren't capture.

## Test gaps to add before merge
1. Empty and partial manifest commits for a hovered episode: items stay visible and new hovers are kept (B1).
2. A Spanish hover with background review on, and with a baseline imported and background review off (B2).
3. Hover-before-capture where the extension's context differs from the sidecar's 2-line context: items stay visible after commit without re-analysis, or with re-analysis when the budget is exhausted.
4. Undo-known, then check `/v2/words` buckets for that lemma (B4).
5. A chunked baseline import and a 5000-record body-size test (B5).
6. Lease expiry during a slow provider call: no double reservation, and the stale finish is fenced.
7. A panicked lane makes the health endpoint report `stalled`.
8. Retrying a job that has a leftover `providerRun`: budget is charged, and pending retries are bounded.
9. PG contract re-run covering `0036` columns in the claim and progress SQL, `review_ingest_reading` at both ends of a document, and the `0034` trigger on all five tables, including only `decision:` context keys bumping the revision.
10. A vocabulary snapshot over 20,000 entries.
11. Deleting a source, then checking whether transcript text remains in jobs.
12. A cross-producer test: web and native preparing the same episode produce identical job IDs, including `trim()` on lines containing `\uFEFF`.

## Not verifiable from what you sent
- The `content.rs` manifest, fingerprint and 409 mapping.
- The brainbase `step`/`permanent`/`Run` serde.
- Migrations `0026_review_pipeline` through `0031`.
- The route table.
- The savi-core `LemmaAgg.knowledge_bucket` field and how it serializes.
- The extension outbox.
- Review preparation runs in scheduled tasks independently of API traffic.
- Doc pages for the new routes and tables, which CLAUDE.md requires in the same commit.

Physical-device QA is still pending, so treat the mobile and desktop paths as unverified until it's done.

## Disposition in progress

Fresh local PostgreSQL contracts now passed the generated metadata columns and claim-budget queries. Empty/partial client source commits are blocked; empty non-deleted API commits are rejected. Japanese routing is language-scoped and preserves valid screenshots. Return to learning is explicitly a learning correction, not a neutral undo. The baseline is one bounded atomic request for the prepared 1,438 records, now one batch INSERT. Larger multi-part imports are unsupported and not used. The worker now records batch completion. Provider time limits are 80 seconds per pass, at most two passes, below the 240-second lease; Brainbase has its own bounded receipt lifetime. Snapshot rejection caches its revision rather than redownloading every 30 seconds. Remaining items still require final verification and disposition.


## Final source pass (before device QA)

# Final adversarial review: Savi PR #79 on top of #72

This is a read-only review of the supplied diff and your dispositions. No tools or commands were run.

## Verdict

**Conditionally mergeable. Not yet.** The original B1–B5 and items 6–10 are fixed or justifiably accepted in the code shown. Four things still gate the merge:

1. One residual B1 path needs a small fix, or explicit acceptance backed by QA evidence.
2. Final green reruns on the merge commit.
3. Release paperwork that CLAUDE.md requires.
4. Physical QA, listed at the end.

Remember that merging is itself the production migration and deploy. `deploy-cloud.yml` runs on push to `main`, and a version bump also ships the desktop app. "No production migration" holds only until you merge.

---

## Remaining blockers

### R1 — Residual B1: a non-matching interested hover is still silently retired on a live (non-deleted) source

Empty and partial commits are now blocked on both clients and on the server (`content::commit` rejects empty non-deleted `analysisIds`). However, two of the four original fix steps were not applied:

- **`review_enqueue`** (PG and in-memory) still marks an interested hover as `superseded` when any manifest exists for the episode. It does not check `deleted`.
  - PG: `managed` is `EXISTS(... payload->>'episodeId'=$2)`.
  - In-memory: the `else if i.review_content.iter().any(...)` branch.
  - Result: `interest()` returns **200 `decision:"skipped"`**. The extension treats that as delivered.
- **`PgStore::review_commit_content`**: the supersede `UPDATE` has no `NOT interested` guard. An already-published hover whose cue key matches no committed cue gets superseded. `retired_ids` then hides its `watch_review` row, scheduled SRS item included. Because no active job will ever match that cue key, the row stays hidden permanently.

**When it triggers:** `cue_key` = (lang, episodeId with `:`→`_`, `lineStartMs`, exact `lineText`). Any difference between the extension's hover payload and the sidecar breaks the match. Examples:
- `lineStartMs` vs `sourceStartMs` offset or rounding
- a different subtitle track
- text normalization differences: joined line breaks, stripped tags, `\uFEFF`

Your contract tests only cover the matching-key case (`early_interest_contract`).

**Fix (preferred, a few predicates):**
- In `review_enqueue`, supersede an unmatched interested hover only if the manifest is `deleted`.
- In the commit's supersede `UPDATE`, add `AND NOT interested` when the new manifest is not a deletion.
- Cost: on an edited source, a stale-text item stays visible. That is cosmetic. Hidden SRS history is not.

**Alternative:** accept the risk explicitly. Then physical QA must show, on a real Netflix episode with ASB #50, that a hover's `(episodeId, lineStartMs, lineText)` is byte-identical to the committed sidecar cue. It must hold for at least one multi-line cue and one cue with markup.

### R2 — Final evidence on the merge commit

- **PG contracts:** must be fully green after the Spanish fixture correction. "Passed except one fixture" does not count.
- **UI suite:** run all 1090 tests after the `accountScope` import fix. Only the focused 25 have been rerun so far.
- **In-memory `review_pipeline` / `watch_review` / `reading` tests:** confirm they ran on the same final SHA. Note that the working tree currently has an uncommitted change to `tests/watch_review.rs`.

### R3 — Release requirements from CLAUDE.md, not yet visible in the diff

- **API and schema docs:** add `docs/cloud-api` pages for all 9 new routes (`/v2/review-worker/health`, `/v2/watch-review/{vocabulary,reconcile,retry,prepare,content,analysis/{id},baseline}`) and the `previous` query on `GET /v2/watch-review`. Add `docs/database` pages for migrations `0026_review_pipeline` through `0036`. These belong in the same commit.
- **Version bump:** `pnpm version:set` and `version:check`. Bump the fork's `wxt.config.ts` too if ASB #50 ships with it.
- **Runbook for the merge-time migration:**
  - `0036` rewrites `review_analysis_jobs` under an exclusive lock. The STORED generated columns and the volatile `created_at` default both force a rewrite. Existing rows get the migration time as `created_at`.
  - `0028` builds a non-concurrent index on `learning_actions`.
  - `0035` backfills every Japanese Reading document. There is no egress until the user opts in.
- **Infrastructure** — The API scales to zero. Review runs in bounded tasks. Confirm scheduling and provider budgets before rollout.
- **Do not put the `backend preview` label on #72 or #79.** Previews hit the production database. If savi-cloud migrates on startup (not visible here; please confirm), a preview would run 0026–0036 on production before merge.
- **Ordering:** #72 merges first. ASB #50 must be live before relying on 503-pending semantics.

---

## High: fix or explicitly accept (not blockers)

**H1 — Persisted AI coverage can hide auto-admitted scheduled practice.**
- `review_reconcile` (PG and in-memory) still appends AI-chosen `coveredBy` point IDs into confirmed records' `points`.
- `filter_known` in `watch_review_list` then hides any item with that `learningPoint`, scheduled items included.
- Scenario: the learner marks sense 2 of a word known, which creates a `known:P2` record with the shared forms. A later analysis judges the scheduled sense-1 item P "covered by" P2. Item P disappears, and no UI path brings it back. Only explicit `learn` creates a protecting `learning` record. Auto-admitted items have none.
- This contradicts the module doc ("Analysis never changes learner knowledge").
- Fix: stop persisting points. `covered_target` already honours `covered_by` per analysis at publish time. Or skip points that have a scheduled item.

**H2 — Hovers are persisted even when `saviSavePausedHovers` is off.**
- `interest()` enqueues the job (with transcript line and context) before any check.
- `tick_lane` later only pauses it. No AI call happens, but the text is retained server-side indefinitely.
- Either confirm the extension never posts hovers with the setting off, or check the setting in `interest()` before `review_enqueue`.

**H3 — The budget undercounts calls.**
- The verification pass in `analyze` is a second paid call per conflicting analysis. Each retry also gets a new lease and therefore a new reservation.
- So real spend can reach 2× per analysis, and a systematically failing fallback burns up to 5 slots per job.
- Either document the budget as "analyses, ≤2 calls each" or reserve two slots.

**H4 — Japanese hovers while paused after baseline import (503) are dropped after 15 minutes.**
- The comment in `save_inner` ("retains this hover until processing resumes") is wrong. The extension keeps it for 15 minutes only.
- Fix the comment and any UI copy, or accept that paused-mode hovers are lost.

---

## Medium / low (accept or follow-up)

- **Desktop banner for legacy captures without `sourceStartMs`.** `review_preparation.rs` correctly refuses them (`source_needs_timing`). The banner in `App.tsx` still says "Savi will retry automatically", which will never succeed. The banner also flickers, because the last per-tick event wins and `source_conflict` is overwritten by the same tick's `synced`/`waiting`.
- **Language matching differs between producers.** Native uses `e["lang"] == "ja"` exactly. Web uses prefix `split(/[-_]/)`, so a `ja-JP` daemon episode is never prepared natively.
- **Edge cases that only affect the all-or-nothing gate, not job identity:**
  - Native `as_i64` rejects integer-valued floats in the sidecar.
  - Rust `trim()` does not strip `\uFEFF`, while JS does.
- **Worker health is a shared `GREATEST`.** A healthy old revision or instance masks a new revision whose worker never started. The deploy health check can therefore pass vacuously.
- **`retireEpisodeVocabulary` returns early when both settings are off.** Deletion does not need the setting (`commit` allows `deleted` regardless), so a previously managed source stays live.
- **Brainbase retry can never recover.** `review_retry` and `review_retry_failed` don't strip `providerRun`. After 600 s every retry fails with `brainbase_deadline_exceeded`, and the verification pass needs `s.ai` even when Brainbase is selected. Acceptable while Brainbase stays env-off.
- **Still open from the prior review, acceptable at two-user scale:**
  - `lease_exhausted` failures carry no reason code.
  - The `vocabulary_gate` lock is global across users.
  - `knowledge_put` has no byte bound.
  - No `EXPLAIN` evidence for `retired_ids` (reads are revision-gated, so this is rare).
- **`watch_review_save` re-lists through the retired filter.** A legacy-path Japanese save on a retired cue returns 500 "Review item unavailable". This is an edge case.
- **Baseline import requeues every non-staged job.** That is a one-time burn of up to 10k jobs against the 150/day background budget. Expected; mention it in the docs.

---

## Justified acceptances

| Item | Why acceptable |
|---|---|
| B1 empty/partial commit | Both clients refuse unless every sidecar line survives. The server rejects empty non-deleted commits. (The residual path is R1 above.) |
| B2 | Both branches are gated on `b.lang=="ja"`. The screenshot is stored before `interest()`. The Spanish test covers background on and imported-plus-paused. The `textTiming` default to `"timed"` is proven by `hover_acknowledges_durable_job…`, which calls `interest()` with no `textTiming`. |
| B3 | Extension outbox verified: it drops only validation-shaped errors, and 503 stays pending. Depends on ASB #50. |
| B4 Return to learning | Intentional learning correction (an append-only `flagged` event) leading to WordBox. Document it as such. |
| B5 | One atomic request under 8 MiB (1,438 records / 2.2 MB) with one `jsonb_array_elements` INSERT. The import marker sits in the same transaction, so it is all-or-nothing. The client must never chunk. |
| 6 Heartbeat | Every lane stamps at loop start, and the oldest stamp is reported. A panicked lane ages out and reads as `stalled`. The worst-case loop (~160 s plus a 30 s sleep) is under the 300 s threshold. |
| 7 Leases | Two passes of 80 s each stay under the 240 s lease. A stale finish is fenced by the lease plus `status='running'`. |
| 8 Pending loop | Bounded by Brainbase's 600 s deadline, which is permanent. |
| 9 Consent | The toggle copy now names existing synced Reading and transcripts. Retention of superseded or failed `lineText` is accepted as "retire, not erase", **provided** the privacy and database docs say so and any account-deletion path covers all `review_*` tables. Verify the second part; it is not visible here. |
| 10 Vocabulary loop | The rejected revision is cached in memory and localStorage. Unchanged revisions return a scalar only. Users above 20k entries silently get no offline labels, which is acceptable. |
| Correction outbox | Online-only, idempotent action IDs, no optimistic state. |
| Staged expiry | 24 h, triggered on enqueue, excludes interested and manifest-referenced jobs. |
| Native retries | SHA-256 fingerprints. Conflicts are parked per summary fingerprint and survive restart. Receipts are namespaced by account. |
| Account isolation | Every store method shown is scoped by `user_id`, under the user advisory lock where it mutates. Client caches are keyed by `baseUrl`+iss+sub. `serverRevision` is now owner-scoped. Native cursors, receipts and conflicts include `(cloud_base, iss:sub)`. No isolation defect found. |
| Egress | No analytics events added. Native diagnostics carry status codes only. Provider logs carry name and HTTP status only. Analysis needs the opt-in. Brainbase is a separate vendor, env-off by default; document it. |
| Deploy guard | Production deploy requires main. Service and preview revisions cannot run the batch command. |

**Not validated, and not implied by the primary-provider pass:**
- OpenRouter's strict `json_schema` with `["string","null"]`.
- The Gemini path.
- All of Brainbase.

The failure mode for each is bounded (retries, then `failed`), but it consumes budget slots. Keep fallbacks unconfigured in production or accept that cost.

---

## Physical QA conditions for the verdict

1. **Netflix with ASB #50 (desktop):** hover several lines, then let native preparation commit the episode. Pass if hovered items stay visible after re-analysis, or reappear after it, with the same item ID and schedule. This is the R1 evidence if you don't apply the fix.
2. **Spanish hover with background on:** saved through the legacy path. **Japanese hover with baseline imported and background off:** the outbox shows it pending, and after re-enabling within 15 minutes it is processed.
3. **Desktop restart mid-upload, and an account switch mid-upload:** no cross-account commit; receipts and cursors resume; no full re-upload after restart.
4. **Legacy capture without source timing:** no commit, existing items untouched. Note whether the banner copy is acceptable.
5. **Delete a captured episode on desktop and on phone:** the manifest is fenced before the media goes, items are retired, and a later offline upload does not revive them.
6. **"Already known" → "Return to learning"** on phone and on desktop. Check the Words bucket and the gloss on the next subtitle line on a second device within about 60 s.
7. **Phone (Capacitor) Review:** background toggle, progress rows, budget-wait copy, and "Retry vocabulary analysis" visibly re-queue failed jobs.
8. **Worker health on the target configuration:** the `/v2/review-worker/health` alert appears in Review when the worker is disabled. Do this locally; not on production.

With R1 fixed (or evidenced through QA item 1), R2 green, R3 done, and items 1–8 passing, I would accept the merge. H1–H4 can then ship as accepted known issues if you choose.

## Final-pass disposition

- R1: fixed independent hover ownership. Unmatched hovers on a live source remain queued. Commit retires previous manifest members and same-cue variants whose interest transfers, but keeps independent hovered cues from another track. Deletion still retires all unreferenced episode cues. Both stores have a mismatch regression plus the preexisting context-edit/early-interest contracts.
- H1: explicit `known:<point>` evidence can only cover that point in the validator. Matching spelling alone cannot expand a reviewed sense. Imported scoped meaning evidence can still be resolved contextually.
- H2: public POST enters through save_inner, which checks hover consent before storing screenshots or calling interest. The internal interest helper is not independently routed. No opt-out bypass found.
- H3: documented analysis-start limits, not billed-call/token/dollar limits. Two sequential passes fit the240-second lease.
- H4 is factually incorrect: extension retryAt is a15-minute backoff, not expiry. The stored row remains after each retryable failure. Verified watch-interest-service.ts lines155–174; no deletion on503.
- Source retirement now checks the manifest even when both feature settings are off; older backend404 remains compatible for unmanaged sources.
- Required API/schema references added, version0.81.0 checked, ASB version companion#56 created; ASB#50 supplies actual hover capture.
- Full shared UI1090, cloudlib191, native preparation5 passed. Follow-up PostgreSQL regressions and physical QA are recorded separately in completion.md.
- Accepted: source retirement preserves study evidence, not erasure; this repository has no reviewed full account-erasure flow. Event-fixture purge is not such a flow. Optional Brainbase stays disabled pending terminal-run recovery and live transport verification. Worker health is fleet-wide; deployment identity must also be checked.


## Focused follow-up (Opus 5.5, CLI, f15cf990 changes)

# PR79 follow-up review: R1, H1, CI disk fix

This review is based on the diff alone, with no tools used. Items marked **verify** depend on code outside the diff.

## Verdict

H1 and the CI disk change look sound. The R1 fix closes the case it tests, but it leaves a closely related path where hover evidence is still retired. One finding could mean the Postgres half of the reported test passes never actually ran. The UI change trades one bug for a possible regression for users who have the feature off. I agree it is not ready.

## Findings

### F1 (R1 variant, medium): hover evidence merged into a capture is still retired by a re-capture with a different track

**Sequence:**
1. A capture commits job `A` for a cue.
2. The user hovers the same cue. Enqueue finds `A` by `cue_key` and folds the hover into it (`job=current; job.interested=true`). No separate hover record survives.
3. The user re-captures with a track that differs by whitespace or line breaks, so the cue doesn't match. This is the same byte-mismatch that motivated R1.

**What happens:**
- **InMemory:** `A` is interested, unreferenced, and its cue is not in `committed_cues`. But `old.analysis_ids.contains(&A.id)` is true, so `A` is superseded.
- **Postgres:** `j.id=ANY($3)` triggers the same result.
- The interest-transfer UPDATE only moves interest to new jobs whose cue matches byte-for-byte, so here it does nothing.

The user's hover evidence is lost. This is R1 with the operations in a different order.

The `old contains j.id` clause only matters for jobs that are interested. Uninterested old jobs are already caught by `!j.interested`. So this clause exists only to retire merged hovers.

**Suggested fix:** for interested jobs, supersede only when `next.deleted` is true or the cue is in `committed_cues`/`EXISTS(n…)`. Drop the `old contains` / `ANY($3)` arm for them. Add a test for capture → matching hover → mismatched re-capture, asserting the hover's job stays queued.

### F2 (evidence, high for the "passed" claim): the Postgres tests may pass without running

`postgres_independent_hover_evidence_contract` does `let Ok(url)=isolated_database_url().await else{return};`. If `isolated_database_url` reads a different variable than `SAVI_REVIEW_TEST_DATABASE_URL`, or can't connect, the test reports a pass.

**Verify:**
- Which env var `isolated_database_url` reads, and whether `watch_review` reads the same one.
- Whether the local "42 passed (both InMemory/Postgres)" run had a reachable database. The local stack in memory is on :55431, while CI uses :55441.

**Suggested fix:** in the dedicated CI step, make a missing or unreachable database a failure when the variable is set. For example, panic if the variable is present but the connection fails.

### F3 (UI, medium, verify): feature-off users now depend on the network when deleting

Before this change, users who never enabled the feature returned before any request. Now every Japanese episode deletion does a `GET /content`.

**Risks:**
- Any non-404 failure throws: offline, 401, 5xx, or a cloud version that answers 405 or similar. If the caller awaits `retireEpisodeVocabulary` before deleting the episode, deletion breaks for users who never opted in. **Verify** the caller's ordering and error handling.
- The 404 escape only works if `watchReviewRequest` throws `ApiError` with `.status`, and `ApiError` is imported in this file. The diff adds no import, and the new test never exercises the catch path. A missing import or a different error class would surface only in `tsc` or at runtime.

**Suggested fix:**
- When the feature is off, swallow all errors, or queue the retirement for later. Don't block deletion.
- Add tests for the 404 path, the `null` path, and a 500 when inactive.

### F4 (Postgres vs InMemory parity, low)

The new Postgres `EXISTS(n…)` compares `lineStartMs`, `lineText`, and `lang`, but not the normalized episode. InMemory's `cue_key` presumably includes the episode, and the interest-transfer query just above does compare it.

This only matters if `old.episode_id != next.episode_id` is possible for one `sourceId`. Even if that can't happen today, add the episode comparison for consistency.

### F5 (H1, low–medium)

1. **Any wrong sense rejects the whole analysis.** When the model attaches a same-spelling `known:` seed for a different sense (exactly the H1 situation, and likely to happen often), `validate` returns `unsupported_coverage` for the entire line. Check the retry and attempt policy, and whether the prompt shows each seed's `points` so the model can avoid this. Otherwise lines with common homographs may fail permanently. Consider treating that target as uncovered instead of rejecting the analysis.
2. **The guard depends on the id prefix, not the data.** Any explicit-sense seed whose id isn't `known:` (for example from a baseline import) bypasses it. `s.points.is_empty() || s.points.contains(&c.point.id)` would express the rule directly. **Verify** what ids and `points` each seed producer emits.
3. **No positive test.** Nothing checks that a `known:` seed with a matching point is still accepted. Over-strictness, such as point ids that aren't stable across runs, would go unnoticed.

### F6 (behavior change to confirm, low)

The enqueue gate is now limited to `deleted`. After a capture is deleted, every new hover on that episode ends up superseded:
- with no existing cue job, it is superseded directly;
- with an existing superseded job, it attaches to that job and inherits its status.

This continues until a re-capture. Confirm that "deleting a recording silences live hover review for that episode" is intended.

Also check concurrency: under READ COMMITTED, a hover enqueue racing a deletion commit can read the manifest as not deleted and insert a queued job after the supersede UPDATE has run. This was possible before too, unless there is a per-user lock.

## CI disk change: OK

- **Assertions are kept.** `debug=0` and `CARGO_INCREMENTAL=0` don't affect `debug-assertions` or `overflow-checks`.
- **The env vars take effect.** Profile settings from env override the `[profile]` section in `Cargo.toml`.
- **Exception:** per-package overrides in `Cargo.toml` (`[profile.dev.package.X] debug=…`) still apply. Check the workspace for any.
- **The new step adds no disk usage.** It uses the same profile and features, so it reuses the binaries already built.
- **The cache key bump is correct.**
- **Optional:** `CARGO_PROFILE_DEV_DEBUG=line-tables-only` keeps panic line numbers at a fraction of the size.

## Before calling it ready

1. Fix F1 and add its test.
2. Prove the Postgres tests ran (F2).
3. Decide how F3 should behave when the feature is off.
4. Complete phone physical acceptance, which is still outstanding.

### Verified disposition

- F1: retained source-fencing policy. An independent hover on a different track survives; once a hover adopts a committed capture identity, replacing that source invalidates its analysis and hides old-context practice. Keeping replaced-source jobs active would undo the context/audio edit fence. Added matching-hover adoption to the existing InMemory/PostgreSQL context-replacement contract. Evidence/history is retained, not deleted. A future independent-interest provenance model could preserve intent through a changed track without reusing stale audio.
- F2: fixed the verification gap. The pipeline helper reads SAVI_REVIEW_TEST_DATABASE_URL, locally port 55441, and now fails loudly if a configured connection or CREATE DATABASE fails. The older watch-review persistence test used SAVI_TEST_DATABASE_URL and had skipped; it now accepts the isolated contract URL and migrates its own fresh database. Latest local run: 42 pipeline and 26 watch tests, including the now-executed persistence check.
- F3: deliberate fail-closed deletion. The caller awaits retirement before removing media; otherwise an offline capture could revive deleted analysis. Disabled users with no managed source or an older 404 API may delete normally. Unknown/500 state blocks deletion visibly. getSettings was already a network dependency before this change. Added null/404/500 tests; 11 preparation client tests pass.
- F4: fixed normalized-episode comparison in PostgreSQL to match cue_key.
- F5: added positive exact-sense acceptance test. Every explicit point confirmation uses known:<point-id>; imported seeds are meaning/family scopes and intentionally remain context-resolvable. Invalid coverage rejects the entire analysis for bounded retry instead of silently changing an AI decision into an admitted target.
- F6: source tombstones intentionally fence stale uploads until an explicit newer capture revision. Per-account transaction locks serialize manifest/enqueue mutations.
- CI profile change approved by Claude; it retains assertions. Final CI still must complete.


## Final focused Opus 5.5 recheck

# PR79 final recheck (f15cf990 → working tree)

**Verdict: no code-level merge blockers remain.** Two things still gate the merge: CI must go green, and CI must actually run the Postgres contracts. The documented residual tradeoffs are adequate, with three small accuracy and record fixes listed below.

## Dispositions

**F1: accepted as an ownership rule.** The changed `context_revision_contract` now covers a matching hover adopting the committed source (`review_enqueue(hover)` sets `old.interested`). After the replacement commit, the interest-transfer UPDATE carries that interest to `next`, because line, start and lang match. `old` is then retired through `ANY($3)`. Evidence stays recoverable: the row keeps `interested=true` and is marked superseded, not deleted. Only the analysis is dropped, which is the point of the context/audio fence.

- **Residual:** if the track changed byte-wise, the interest is lost from the active queue. The disposition names this, along with the future provenance model, so it is documented enough.
- **Optional test gap:** add `assert!(s.review_job(user,&next.id)…interested)` after the replacement commit. Today the test proves `old` is retired but not that interest was transferred, and the transfer is the half of the rule that protects the user.

**F2: fixed when the variable is set.** `isolated_database_url` returns `Err` only when `SAVI_REVIEW_TEST_DATABASE_URL` is unset. A bad URL, a bad port, an unreachable database, or a failed `CREATE DATABASE` now panics. `watch_review` uses the same isolated path and now runs `migrate()`.

- **Remaining gap (merge gate):** if the CI step doesn't export the variable, every `postgres_*` test still reports a pass without running. Confirm the dedicated step sets it, or add `test -n "$SAVI_REVIEW_TEST_DATABASE_URL"` to that step. That turns the gap into a hard failure.
- **Nit:** the isolated `savi79_contract_*` databases are never dropped. CI runners are ephemeral, but they will pile up on the local :55441 instance.

**F3: accepted as fail-closed.** The code matches the disposition:
- Users with the feature off get through on `null` or on an `ApiError` 404.
- Active users get no 404 escape.
- Any other failure throws before media removal.
- `ApiError` is imported.
- The `getSettings` dependency already existed, so offline deletion for users who never opted in is not a new regression.

Accuracy nit: the disposition says there are "null/404/500 tests", but the third test rejects with a plain `Error('storage unavailable')`, not `ApiError(500)`. Both take the same branch, so the behaviour is covered. Either change the test to `new ApiError(500,…)` or reword the disposition.

**F4: fixed.** The `EXISTS(n…)` subquery now compares the normalized episode, the same way the transfer query does.

**F5: accepted.** The positive exact-sense test is present. Rejecting the whole analysis for a bounded retry is a defensible policy. The `known:` prefix guard is still keyed on the id, not the data. It is equivalent to `points.is_empty() || points.contains(id)` only while imported seeds keep `points: []`. That is optional hardening, not a blocker.

**F6: accepted.** Tombstone fencing until a newer explicit revision is pinned by `early_interest_contract` and `unmatched_hover_contract`. The per-account lock claim can't be checked from the supplied excerpt. The comment "under the source lock" and the passing Postgres contracts are consistent with it, but no test exercises a real race, so it rests on review rather than a test.

**CI profile:** previously approved, and assertions are retained.

## Other observations

- `apps/web/qa/review-pipeline.tsx` switches to `../src/index.css`. This change sits outside the findings and none of the dispositions mention it. It is a QA harness only; per the project's testing rule, check visually that the harness page still renders styled.
- The `docs/history/review/review-79-adversarial-review.md` record has two problems:
  - The pasted review keeps "4. Complete phone physical acceptance, which is still outstanding". The dispositions don't record that it is now complete. Add a line, or a pointer to `completion.md`, so the doc doesn't contradict the merge state.
  - The pasted `# PR79 follow-up review` is an H1 nested under an H2. This is cosmetic: demote it.

## Merge checklist

1. Exact CI is green.
2. The CI Postgres step demonstrably sets `SAVI_REVIEW_TEST_DATABASE_URL`, so the contracts ran rather than skipped.
3. Optional, before merge: assert `next.interested` in the F1 test; make the third F3 test use `ApiError(500)`; record phone acceptance in the doc.

Physical acceptance is now complete; see [completion evidence](review-79-completion.md). The CI PostgreSQL step explicitly exports SAVI_REVIEW_TEST_DATABASE_URL. Added the interest-transfer assertion and exact ApiError(500) regression. The synthetic browser harness was visually checked with the production stylesheet.


## Final test-fixture and version-companion review

# PR79 test-correction + ASB56 review

**Verdict:** The test diffs don't weaken anything that matters, and several of them are stricter than before. Two scope items need answers before sign-off, and a few tests should be tightened.

## Scope items to resolve first

1. **`crates/savi-cloud/src/store.rs` is modified in the working tree but not in this diff.** The git status snapshot shows it as `M`, which contradicts "solely test corrections." The two new `review_pipeline.rs` assertions also look like tests of *new* behavior rather than stale-test fixes:
   - "matching hover adopts the managed source identity"
   - "interest transfers to replacement context"

   That suggests `store.rs` implements them. Either show that diff for review, or confirm it is already covered by the PR79 code review and is just uncommitted here.
2. **Global version sync for ASB56.** Per CLAUDE.md, the fork's `const version` must equal the savi root `package.json`. Root `package.json` doesn't appear in the dirty set, so confirm the root is already `0.81.0` (perhaps from `014181306`) and that `pnpm version:check` passes. If the root is still `0.80.x`, ASB56 ships a mismatched version. The version-only change itself is fine, and I see no behavior change and no Netflix acceptance claim.

## Tightening suggestions (not blockers)

- **`review.spec.ts` close buttons: `/^Close (著しく|秩序)$/`.** Both tests open 著しく, so allowing 秩序 accepts the wrong dialog. This matters most in the first test, where nothing else checks which word opened. Pin it to `Close 著しく` with `exact: true`.
- **`review.spec.ts` dialog name changed from `Definition of 著しい` to `著しく`.** This drops an implicit check that the surface form resolved to the lemma in the player dictionary. If the shared dialog still shows the dictionary form, add `toContainText('著しい')` to keep that coverage.
- **`review.tsx` heard fixture.**
  - `heard` and `heard-once` both get pushed into one array, so tests can't tell which endpoint the client used.
  - There's no dedup by `eventId`, unlike the real idempotent server, so a client retry would double-count in QA but not in prod.
  - Fix: record `path` and dedup on `eventId`.
  - Echoing `body.eventId` is fine: if the client omits it, JSON drops the field and the receipt check should fail.
- **`reading.spec.ts`: `Translate selected… | Update translation`.** Which button appears depends on cached state, which hints at order or persistence dependence in a fresh page. Pin it to whichever one a clean fixture actually renders.
- **`reading-shows.spec.ts`:** Relaxing `readyState ≥ 4` to `≥ 2` plus `currentTime > 0` is acceptable. `currentTime > 0` is better proof that playback started, and the later `resumed ≥ 4900` assertion fails closed if the pause races the restore-seek. For the resume leg, polling `currentTime ≥ 4.9` instead of `> 0` would remove that race.
- **`(?:, known)?` label regex.** It is fine for tests that aren't about status, and anchors keep it exact. Since the optional group now hides the status in ~20 call sites, make sure one dedicated test pins both the known and unknown label forms. Hoisting the regex into a shared helper would also help.

## Confirmed correct or stricter

- **`isolated_database_url` uses `expect` instead of `?` on parse, connect, and CREATE DATABASE.** Previously an unreachable DB returned `Err`, and every Postgres contract test silently passed. Now a missing env var still skips, but a misconfigured DB fails. This is a real improvement.
- **Callsite host checks moved from `starts_with(port)` to `host_str == 127.0.0.1`.** This is not a weakening, because the helper still asserts port 55439/55441 and `set_path` preserves the port. Re-adding the port check at callsites would be harmless defense in depth.
- **`watch_review.rs`:** The isolated-DB path and the `migrate()` call are good. Note that `migrate()` now also runs against the shared `/savi_feature_test` DB on the legacy path, which is acceptable on localhost. Per-test databases are never dropped, which is pre-existing clutter.
- **Explicit-sense test:** The added positive case (matching point → `Ok`) keeps the negative case from passing vacuously.
- **`reviewPreparation.test.ts`:** Both new cases are sound. The 404/no-source case asserts that no deletion commit is sent, and the 500 case fails closed. One check: the cumulative `toHaveBeenCalledTimes(1)` then `(2)` assumes a `beforeEach` clears mocks. Confirm it does, or the counts include calls from earlier tests.
- **Mechanical fixes:** `sleep-timer` account-scoped key, `Play sentence` label, the `p.reading-quote` and `Sentence translation` region locators, and the `review-pipeline.tsx` switch to `apps/web/src/index.css` are all correct. For the CSS switch, verify `index.css` imports the UI stylesheet.

Resolved scope checks: the one-line normalized-episode SQL comparison was already reviewed in the previous F4 recheck; the hover-interest assertions exercise existing source-adoption behavior. Savi root and component versions are 0.81.0 and pnpm version:check passes. ASB #56 changes only its version constant to 0.81.0; both its Node 22 test and build CI pass. Client preparation tests reset mocks in beforeEach; shared known-label behavior has dedicated UI coverage. The final extra roof selector uses the same anchored optional-known pattern as this reviewed diff.


## Hosted WebKit test challenge and resolution

# Adversarial review: SaviPR79 test-only changes

I made no tool calls, so everything below comes from the diff and your report. Repo-dependent claims are marked as hypotheses.

## Verdict

The interior-position test is a reasonable addition, and it is stronger than the old test in one respect, covered below. It should not merge in this form. There are three blockers.

---

## Blocker 1: Removing the EOF case drops coverage of a realistic user path, and "engine edge case" is unproven

**Proven (from your report):**
- On Linux WebKit, after seeking to 12s, the console logs `Failed to load resource: blob…` and Back 10 leaves `currentTime` at 0.
- The readiness checks (`readyState >= 2`, `currentTime >= 11.9`) passed before the failure, so this is not a loading race.
- macOS WebKit passes the same case.

**Hypothesis (the new comment states it as fact):** that this is "a separate media-engine edge case." Nothing in the evidence rules out app code.

"Press Back 10 after the clip ends" is one of the most common things a re-listen user does. Two app-side explanations fit the symptom and are cheap to rule out:

1. **`play()` racing against an ended element.**
   - Per the HTML spec, calling `play()` on an element that *has ended playback* seeks to the start.
   - If the Back 10 handler calls `play()` before the seek lands, the element restarts at 0. That matches the symptom exactly.
   - A slow engine would show this and a fast one would hide it. This would be an app bug, and it could hit iOS WKWebView under load.
2. **Blob URL revocation or recreation.**
   - Linux WebKit uses a GStreamer backend, which may re-read the blob on a seek after EOF.
   - macOS uses AVFoundation, which may have the resource buffered.
   - If the app revokes or recreates the object URL after load, only Linux would notice. The `Failed to load resource blob` line points this way.

**Action:**
- Keep the 11s test.
- Also keep a separate "Back 10 from end" test running on every project. Mark it `test.fail(isLinuxWebKit, '<issue link>')` so it stays tracked and alerts when it starts passing. Do not delete it.
- Before calling it an engine issue, check on Linux WebKit:
  - the handler's ordering of `play()` versus `currentTime =`
  - `audio.ended`, `audio.error`, and `networkState` around the click
  - a monkeypatched `URL.revokeObjectURL` that logs calls
  - reaching EOF through natural playback instead of the slider

## Blocker 2: The new assertions can't detect the observed failure mode (rewind to 0, then play)

- `expect.poll(...).toBeGreaterThanOrEqual(1)` retries for the default timeout of about 5s.
- If Back 10 jumps to 0 (the Linux symptom) and playback continues, `currentTime` passes 1 within about 1s.
- The follow-up `< 3` read then sees roughly 1.x and passes.

So the exact defect you found would go green on any engine where playback proceeds after the bad seek. The old test had the same hole: 0 plus 2s of play also cleared `>= 2`.

**What the change does fix:** a no-op rewind used to pass from 12s (12 ≥ 2). It now fails the `< 3` check.

**Action:** Before the click, install a one-shot `seeked` listener that records `currentTime`. Assert that the recorded value is about 1 (for example `0.9–1.2`). Keep the bounded play-progress check after that.

## Blocker 3: The pre-rewind poll proves almost nothing, and the fix hasn't run on Linux CI

**Proven:**
- `currentTime` reflects the official playback position, which updates when you set it.
- In the failing run, `currentTime >= 11.9` passed while the media pipeline was broken.

**Hypothesis:**
- The new `>= 10.9` poll shows that the seek "took." It does not.
- If the blob failure is triggered by *any* seek after load, and not just a seek to EOF, the 11s variant could fail, or pass silently thanks to Blocker 2.
- Your report shows the 11s variant green only on local and macOS runs, not on Linux WebKit.

**Action:**
- Fail the test on media errors: assert `audio.error === null` after the rewind.
- Collect `page.on('console')` messages matching `Failed to load resource` and assert there are none.
- Get one green Linux CI run of the changed spec, ideally with `--repeat-each`, before claiming it is resolved.

---

## Checked and not blocking

- **`readyState >= 2` gate:** it removes incidental coverage of "slider interactable before metadata; early seek dropped." That is a possible product issue in its own right, and the comment admits WebKit exposes the slider early. Consider a dedicated test. It isn't a blocker because readiness was ruled out as this failure's cause.
- **Node-side WAV for the delayed test:** this is the right fix. The 7.6s array transfer per range request was a test artifact.
  - Remaining risk: the route now ignores the actual blob the app produced. If the shows surface ever serves different audio, the test silently serves mismatched bytes.
  - Optionally assert the intercepted blob's `size` equals `bytes.length`.
  - Also confirm that the range-slicing code below the hunk handles a `Buffer` rather than `number[]`; you can't verify it from the diff.
- **CI sharding:** the comment "one viewport per runner" is not guaranteed by `--shard=N/6`. Playwright shards test groups, not projects. It only holds because 6 projects × 78 tests divide evenly in project-major order. Reword the comment or pin it with `--project`.
- **`workers=1`:** the claim that CPU starvation caused the 1.3s subtitle failures is a well-supported hypothesis, since the failures disappeared with no tolerance changes. It is not proven, but it is acceptable for a CI config change.
- **`reading.tsx`:** the import now sits above the "Synthetic QA surface only" header comment. This is cosmetic; move the import below it.

Disposition: EOF test retained, proposed interior replacement abandoned. Added bare HTML audio control and media lifecycle/revocation attachments to diagnose Linux WebKit directly. No expected-failure skips or looser playback tolerances added.

Subsequent evidence: bare HTML audio reproduced the identical network error in Linux WebKit (run38200949240), with no application playback callback or URL revocation. The EOF case is retained as an expected failure only on that engine, tracked by #91; macOS WebKit and Chromium must pass it. Separate interior rewind now asserts the seeked event position and no media error. Slow-audio bytes are generated by the same shared QA helper and sliced as a Buffer. Full hosted CI remains the final acceptance gate; the diagnostic-only workflow is labeled separately.


### Final media-test review

I found **one blocking issue**. Everything else you listed holds up.

## Blocker: a leftover event can falsely confirm Savi's EOF seek

In `rewind from EOF retains the final position before resuming`, the init script records `seeked` from **every** `HTMLMediaElement` into the same `__qaMediaEvents` array. Nothing clears that array between the bare test and the Savi test:

1. The bare control sets `currentTime = duration` (12). Where that works (macOS WebKit, Chromium, Linux Chromium), it records `{event:"seeked", time:12}`.
2. `a.remove()` deletes the element but leaves its events in the array.
3. The Savi slider is set to `12000`, then `expectSeek(page, 12)` runs. That check passes straight away from the bare element's leftover event, whether or not Savi's player ever seeked.

So on exactly the engines that must pass, the EOF step never checks Savi. This is the "interior seek must observe the event" requirement again, now at the EOF step. The later `expectSeek(page, 2)` limits the damage but doesn't fix it. "Back 10 seconds" can still land at 2 because Savi computes the target from its own position state, so a Savi player that never reached the media's end can still pass.

**Smallest fix:** call `await clearSeekEvents(page)` right after `audio.evaluate(a => a.remove())`, before clicking `雨上がりの散歩`. A sturdier fix is to tag each element (e.g. `a.dataset.qa = "bare"` / `"savi"`, recorded in each event) and have `expectSeek` match only Savi's element. That also protects `afterEach` diagnostics from mixing the two elements.

## Checked, no blocker

- **Expected failure on Linux WebKit:** the bare `expect(result.error).toBeNull()` fails first, so `test.fail` is satisfied, and an unexpected pass fails CI. One accepted trade-off: on Linux WebKit any failure counts as the expected one, including the Savi half never running. Since #91 tracks it and the other engines cover Savi, that's fine.
- **Bare wait condition:** `a.error || !a.seeking` is sound, because setting `currentTime` sets `seeking` straight away and it stays true until the seek ends. It doesn't assert `time ≈ duration`, but `error === null` is the signal that tells the two failure kinds apart, so that's not a blocker.
- **Main rewind test (11 → 1):** this test has no bare element, so no leftover events. `clearSeekEvents` runs before the rewind, and the 0.9–1.2 window rules out "reset to 0 then play". It's valid.
- **Workflow:**
  - On push, `inputs.browser_probe` is null, so the concurrency group ends in `full` and the job is named "mobile review…".
  - The diagnostic run has a different job name, so it can't satisfy the required check.
  - `rust`, `gate` and `typescript` are skipped in diagnostic mode, and `rust-platforms` is skipped through `needs: gate`. That's correct.

## Not blocking, worth tightening

In the replay test, the `5000` slider seek before "Replay previous sentence" is never confirmed. If that seek is dropped, playback sits at about 1.x seconds, and replaying the previous sentence from there may also land below 1, so the check can pass without the seek. Adding `await expectSeek(page, 5)` (after a `clearSeekEvents`) would close that gap.

Disposition: cleared captured seek events immediately after removing the bare control, so it cannot satisfy Savi assertions. Also added seek completion for the5-second previous-sentence setup. Tightened the Linux exemption further: it is applied only after matching the exact independent errorcode/message; setup failures, a different error or a fixed engine fail normally. No application code changed.
