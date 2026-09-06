# POST /v2/watch-review

All routes require the signed-in account. Sentence actions never mark words known or change Anki.


Save a bounded subtitle line. Existing `learn`, `refresh`, and opted-in `hover` inputs remain accepted; `bookmark` explicitly saves without AI or a due date. Hover requires >=1500 ms dwell and `saviSavePausedHovers=true`. Strong AI selects one evidenced learning point, skips ordinary known lines, or stays pending on provider/validation failure. Successful hover decisions create candidates. Pending returns 503; the extension retains its local queue for retry. Explicit bookmarks are independent of hover consent.

AI selection is not admission. With `saviAutoAdmit=true`, new AI candidates attempt admission under the same atomic limits as manual admission; when full, the candidate remains saved. Default automatic admission is off. Original items are immutable and retries return their current projection.

The strong selector uses Claude Opus 5 when `SAVI_ANTHROPIC_API_KEY` is configured, then Gemini 3.1 Pro through OpenRouter or Gemini if available. It never falls back to the generic inexpensive model chain. Provider calls share an 80-second budget, with at most 40 seconds per call. Keys belong only to backend configuration; the persistent local-test launcher forwards `SAVI_ANTHROPIC_*` from its private runtime configuration. An unavailable or invalid assessment remains pending for the existing durable retry, without scheduling a review.
