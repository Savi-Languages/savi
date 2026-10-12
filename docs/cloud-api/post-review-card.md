# POST /v2/review/card

Supabase bearer required. Shared desktop/mobile card renderer and embedded Japanese dictionary. This endpoint never contacts AnkiConnect or a desktop filesystem.

Body: `episodeId`, `lineText`, `term`, optional `context` (up to 20 neighboring lines), `enrich` (default false), `promptOnly`, `defaultPrompt`, `instructions` (at most 8000 bytes). Supplying `prompt` is rejected: the generated evidence and JSON output contract are read-only.

Returns `{html, source:"savi", enriched, media:{}, prompt, promptStatus:"sent"|"prepared", instructions}`. Without `enrich`, only dictionary, readings, kanji, sentence furigana, or a previously saved successful explanation are returned; no AI call. With `promptOnly`, no AI call. Explicit generation uses the cloud's strong-learning provider and validates a bounded JSON response before replacing the saved answer. Failure returns 503/502 and leaves the prior answer untouched.

Successful generations persist in existing account-scoped `watch_review_context` under `reviewCard.<content UUID>` and are shared by every device on that account. Keys include episode, term, and sentence; raw bearer tokens never enter storage keys. Existing screenshot route remains separate. Cloud cannot retrieve unsynced Anki card media.

`lang` defaults to `ja` for legacy callers. Explicit non-Japanese requests are rejected before dictionary lookup, cache reads, or AI work. Clients also reject unsupported rich-card languages locally.
