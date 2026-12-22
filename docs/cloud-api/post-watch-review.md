# POST /v2/watch-review

All routes require the signed-in account. Sentence actions never mark words known or change Anki.


Save a bounded subtitle line. Existing `learn`, `refresh`, and opted-in `hover` inputs remain accepted; `bookmark` explicitly saves without AI or a due date. Hover requires >=1500 ms dwell and `saviSavePausedHovers=true`. Strong AI selects one evidenced learning point, skips ordinary known lines, or stays pending on provider/validation failure. Successful hover decisions create candidates. Pending returns 503; the extension retains its local queue for retry. Explicit bookmarks are independent of hover consent.

AI selection is not admission. With `saviAutoAdmit=true`, new AI candidates attempt admission under the same atomic limits as manual admission; when full, the candidate remains saved. Default automatic admission is off. Original items are immutable and retries return their current projection.

The strong selector uses Claude Opus 5 when `SAVI_ANTHROPIC_API_KEY` is configured, then Gemini 3.1 Pro through OpenRouter or Gemini if available. It never falls back to the generic inexpensive model chain. Provider calls share an 80-second budget, with at most 40 seconds per call. Keys belong only to backend configuration; the persistent local-test launcher forwards `SAVI_ANTHROPIC_*` from its private runtime configuration. An unavailable or invalid assessment remains pending for the existing durable retry, without scheduling a review. Model confidence has a 0.70 sanity floor, but acceptance primarily depends on the grounded quote, supplied lemmas, permitted category, specific novelty and familiarity evidence; confidence is not treated as a calibrated learner-knowledge score.

With the account preference `saviRecordedHistoryComplete=true`, the selector receives `knowledgeBaseline: "recorded_history_complete"`. Words with no matching study or prior-day encounter evidence are labelled `new_to_baseline` for recommendations. The tutor must not defer merely by speculating about undocumented knowledge. Exact studied expressions, known words, scene ambiguity and source-grounding checks still apply. Default/missing preference keeps the `open_world` policy. Baseline policy/version is included in the assessment cache identity; already saved cards and word knowledge are unchanged.

Bookmarks and hover candidates remain distinct in either save order. Retries preserve existing legacy bookmark IDs and learning-card IDs, including their review schedules and dismissals. Direct learning saves and selected sentence targets share the same learning-card identity. No database migration is required.

Existing non-bookmark learning evidence still suppresses repeated hover assessment on the same line. Legacy hover decision keys are retained, including pending retry deadlines and skipped-decision caching.

When a legacy bookmark owns a focused learning ID, direct saves, refreshes
and selected targets share a separate learning ID. The bookmark keeps its
original dismissal and history.
