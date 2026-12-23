# Review from watching

> **Feature history.** Use this for the original intent. Check today’s callers and tests before applying any steps or assumptions. [Docs guide](../README.md#which-docs-to-use)

Review → From your watching holds curated learn/refresh expressions and whole-line interests. This is a separate sentence collection, not a vocabulary-knowledge projection. A hovered sentence does not mark any word unknown. No Anki export occurs.

## Behavior

The signed-in user's `saviSavePausedHovers` setting defaults false. With the updated browser extension and the preference enabled, an exact primary subtitle cue hovered continuously for 1.5 seconds while paused is saved. Leaving, playing, seeking, changing episode or changing account cancels the dwell. A notification overlay or translated second track does not qualify.

Saves carry language, episode ID, original source cue times and sentence text. The extension uses a durable account-and-backend-bound outbox, tries immediately, then every minute and on background startup. A cached explicit opt-in permits offline queuing for at most 24 hours. The server rechecks consent; disabling collection drops that account/backend's pending hover saves on the next successful drain. Existing saved items stay available.

The desktop review initially hides the sentence/meaning for recall. Replay maps the original source timestamp to its exact sidecar cue in condensed audio. Missing local audio leaves text review available. Curated explanations are stored; hover lines can request a labelled machine translation on reveal. The user can dismiss and restore accidental saves.

Again schedules 10 minutes; Got it schedules 3 days. These are simple revisit intervals, not FSRS or proficiency grades. Ratings require connectivity and report failure without advancing. Due counts refresh while the page is open.

## API and persistence

- `GET /v2/watch-review`: `{items, savePausedHovers}` for authenticated user.
- `POST /v2/watch-review`: bounded text, language, stable episode ID, source start/end milliseconds, focus/meaning/reason, kind `learn|refresh|hover`; hover requires `dwellMs >= 1500` and opt-in.
- `PUT /v2/watch-review/{id}`: `{rating: again|good|dismiss|restore}`; another user's item is 404.

Migration 0022 stores a version-independent JSON payload plus mutable due/dismissed columns in PostgreSQL. Identity is SHA-256 of `[language, episodeId, sourceStartMs, trimmedFocus]`. Duplicate writes preserve prior explanation, rating and dismissal. The in-memory test store follows the same contract.

## Validation and current scope

Cloud tests cover auth, ownership, duplicate writes, interval preservation, opt-in, invalid cues, dismissal and restoration. UI tests cover source-to-condensed mapping and language/due filtering. Extension tests cover dwell, playback cancellation, exact primary cue matching, opt-out and offline backend/account isolation. The user's initial local feature-test batch contains 8 learn and 6 refresh expressions from the recorded Trillion Game episode.

This feature is installed in the local Feature Test app/backend and built extension, not deployed to production. Reload the extension and Netflix after a browser build. It does not reconstruct historical whole-line hovers, generate a new curated batch automatically at recording completion, or guarantee local audio for a line saved without recording. The `savi-watch-review` skill performs future contextual recommendation sessions on request.

## Intelligent hover selection

A qualifying hover now submits a candidate, not an unconditional review card. The extension includes up to four nearby primary-track dialogue cues. The cloud compares current Savi explicit knowledge/review maturity with a separate, dated Anki study-evidence snapshot. Passive encounters and sentence-card component matches do not establish mastery. By default missing evidence does not establish ignorance. With the explicit account setting `saviRecordedHistoryComplete=true`, missing history is instead treated as new to the learner's chosen Anki/Savi baseline for recommendations, without changing vocabulary grades. Fresh direct Anki targets can support familiarity; suspended cards only establish prior study. Related exact phrase examples are prioritized ahead of incidental word overlaps.

The dedicated selector prefers Claude Opus 5, with Gemini 3.1 Pro through OpenRouter or direct Gemini as alternatives. It does not use the generic `quality` route, `openrouter/free`, or fast-model defaults. Keys remain server-side. JSON decisions are validated for category, bounds, confidence sanity, source quote and supplied target lemmas. The 0.70 confidence floor rejects plainly uncertain output; grounded evidence checks carry the decision because model confidence is not calibrated learner knowledge.

- Familiar ordinary sentence: skip when the learner evidence supports that conclusion.
- Useful new word/expression: save one focused target with its contextual explanation.
- Familiar words with a new idiom, sense, contraction or pragmatic construction: may save, but must identify a specific uncovered learning point.
- Noise: skip.
- Missing context, contradictory evidence, malformed/truncated output or unavailable strong model: keep pending; never silently accept or discard.

Migration 0023 adds account-private `watch_review_context`: `decision:<cue-id>` audit documents and `anki:<lang>` supplemental snapshots. These never modify proficiency. Successful skip decisions are cached up to 24 hours, invalidated when the Savi evidence version, Anki snapshot, or phrase-specific review history changes. Pending decisions retry at most every 15 minutes through the durable extension outbox. Already-saved cues retain their content and ratings. The Review page exposes recent selected/skipped/pending decisions and reasons and refreshes while it is open.

`PUT /v2/watch-review/knowledge` accepts a bounded, timestamped `KnowledgeSnapshot` and ignores older snapshots. For Japanese learners who explicitly enable “Treat my Anki and Savi history as everything I know,” the desktop refreshes this automatically on launch, after connectivity returns, and at most every six hours while Anki is available: local `GET /v2/anki/knowledge` reads AnkiConnect and uploads only the compact snapshot. Other languages remain off until deck allowlists prevent unrelated Latin-script notes from entering the snapshot. The Review page shows its timestamp and count and provides an immediate refresh button. `scripts/export-watch-review-evidence.py COLLECTION OUTPUT` remains a manual fallback. Both paths export highlighted targets, explicit expressions and whole-card prompts without exploding sentences into allegedly known words. Savi's own learning evidence updates through normal sync. Anki snapshots older than 30 days cannot assert current mastery.

Future selection calls receive relevant Savi review targets with their state, feedback, review count, stability and due time. This evidence is scoped to the saved learning point: a successful sentence review does not mark every constituent word known. A recurrence is worth saving only when it adds a new sense, construction, register, or demonstrated recall need.

Validation: deterministic policy, auth, isolation, known-line skip/cache, pending-on-AI-failure, quote/lemma grounding, strong-route-only, PostgreSQL persistence, exporter extraction and extension retry tests pass. A tiny live Gemini 3.1 Pro connection request succeeded, but the full six-case live quality evaluation is BLOCKED: OpenRouter reports insufficient credit for a full assessment; the direct Gemini key reports quota exhaustion. No live accuracy claim is made. `cargo run -p savi-cloud --features postgres --example watch_selection_check` runs the bounded live evaluation when provider env and `SAVI_SELECTION_REPORT` are supplied. Claude's independent critique was unavailable due to an expired CLI session.
