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
- Cloud Run CPU allocation: request-based billing throttles CPU when idle, which stalls these background workers.
- Doc pages for the new routes and tables, which CLAUDE.md requires in the same commit.

Physical-device QA is still pending, so treat the mobile and desktop paths as unverified until it's done.

## Disposition in progress

Fresh local PostgreSQL contracts now passed the generated metadata columns and claim-budget queries. Empty/partial client source commits are blocked; empty non-deleted API commits are rejected. Japanese routing is language-scoped and preserves valid screenshots. Return to learning is explicitly a learning correction, not a neutral undo. The baseline is one bounded atomic request for the prepared 1,438 records, now one batch INSERT. Larger multi-part imports are unsupported and not used. Worker heartbeat now uses the oldest lane progress timestamp. Provider time limits are 80 seconds per pass, at most two passes, below the 240-second lease; Brainbase has its own bounded receipt lifetime. Snapshot rejection caches its revision rather than redownloading every 30 seconds. Remaining items still require final verification and disposition.
