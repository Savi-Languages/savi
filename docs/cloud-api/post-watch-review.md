# POST /v2/watch-review

Omitting `textTiming` selects `timed`. Supply a nonnegative `lineStartMs`
and a later `lineEndMs`, up to 120 seconds apart. A cue can start at zero.
For text without timestamps, set `textTiming` to `untimed` and supply zero
for both times. Omit `screenshotDataUrl`. Invalid spans, unknown timing
values and screenshots on untimed text return HTTP 400. Text and focus
distinguish untimed targets that share the same episode and zero span.

All routes require the signed-in account. Sentence actions never mark words known or change Anki.

Save a bounded subtitle line. Existing `learn`, `refresh`, and opted-in `hover` inputs remain accepted; `bookmark` explicitly saves without AI or a due date. Hover requires >=1500 ms dwell and `saviSavePausedHovers=true`. Strong AI selects one evidenced learning point, skips ordinary known lines, or stays pending on provider/validation failure. Successful hover decisions create candidates. Pending returns 503; the extension retains its local queue for retry. Explicit bookmarks are independent of hover consent.

AI selection is not admission. With `saviAutoAdmit=true`, new AI candidates attempt admission under the same atomic limits as manual admission; when full, the candidate remains saved. Default automatic admission is off. Original items are immutable and retries return their current projection.

The strong selector uses Claude Opus 5 when `SAVI_ANTHROPIC_API_KEY` is configured, then Gemini 3.1 Pro through OpenRouter or Gemini if available. It never falls back to the generic inexpensive model chain. Provider calls share an 80-second budget, with at most 40 seconds per call. Keys belong only to backend configuration; the persistent local-test launcher forwards `SAVI_ANTHROPIC_*` from its private runtime configuration. An unavailable or invalid assessment remains pending for the existing durable retry, without scheduling a review. Model confidence has a 0.70 sanity floor, but acceptance primarily depends on the grounded quote, supplied lemmas, permitted category, specific novelty and familiarity evidence; confidence is not treated as a calibrated learner-knowledge score.

With the account preference `saviRecordedHistoryComplete=true`, the selector receives `knowledgeBaseline: "recorded_history_complete"`. Words with no matching study or prior-day encounter evidence are labelled `new_to_baseline` for recommendations. The tutor must not defer merely by speculating about undocumented knowledge. Exact studied expressions, known words, scene ambiguity and source-grounding checks still apply. Default/missing preference keeps the `open_world` policy. Baseline policy/version is included in the assessment cache identity; already saved cards and word knowledge are unchanged.

Timed bookmarks and hover candidates have distinct identities in either save
order. Existing bookmarks, hover decisions, retry deadlines and review
schedules keep their original identities. When a legacy bookmark owns a
focused learning ID, direct saves, refreshes and selected targets share a
separate learning ID.

## Saving and studying a line

Set `bookmarked` on a new item to choose whether it appears in
[Saved items](./get-watch-review.md#saved-items). Omitting it keeps the
legacy behavior. Use `kind: "bookmark"` with `bookmarked: true` to save a
line without scheduling practice. For an existing item, use
[`save_bookmark` or `remove_bookmark`](./put-watch-review-id.md).

For a timed study request with `kind: "bookmark"`, `bookmarked: false`
and a nonempty focus, the server first looks for a vocabulary target with
the same language, episode, cue times, line text and focus. It excludes
bookmarks and discoveries, preferring a scheduled match and then the
oldest match. If it finds one, it returns that item unchanged.

## Spotify and untimed text

Spotify songs and podcasts use `spotify:track:<22-character-id>` and `spotify:episode:<22-character-id>`. Optional `textTiming` defaults to `timed` for existing callers. Timed lines retain the existing positive span of at most two minutes. `untimed` requires `lineStartMs=0` and `lineEndMs=0`; these values mean absent timing, never a playable span. Untimed interests deduplicate by account, language, item, trimmed text and focus; they do not create heard events. Their review cards offer the canonical Spotify source link and text review, without exact audio replay. Existing timed identities and schedules are unchanged. Payload storage is additive; no new database is needed.
