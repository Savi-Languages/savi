# POST /v2/watch-review/scene

All routes require the signed-in account. Sentence actions never mark words known or change Anki.


Explicit AI request with `task` (`search`, `prompt`, `feedback`), `language`, `intention`, optional typed `response`, and `lines: [{id,text}]`. At most 300 supplied lines and 50 KB of text; the client describes this search scope and selected-episode priority. No background transcript upload occurs. Original audio remains on its existing local/Drive path.

Returns `{answer:{sourceIds,explanation,prompt,feedback,alternatives},model}`. All source IDs must belong to the supplied lines; invalid structured responses return 502. Only the original client-held text is displayed as a subtitle quote. Generated alternatives are labelled separately. A strong provider is required; unavailable/quota-limited providers return 503 and do not mutate any learning state. Output practice allows multiple valid responses and feedback is requested explicitly.

Settings: `saviImmersionMode` (`watch`, default; `explore`; `listen`) is shared with the updated extension. Watch suppresses automatic target-card pauses and hover mining; Explore still requires hover consent; Listen provides original audio and reversible subtitle reveal. Existing general subtitle/player preferences are preserved.

Scene requests share the [strong provider selector](post-watch-review.md): configured Claude Opus 5 first, then Gemini 3.1 Pro, within an 80-second total provider budget.
