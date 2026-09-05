# GET /v2/shows/{tmdb}/season/{season}/targets?lang=ja

Authenticated account-specific rules-only season preview. Reads cached public episode profiles; no OpenSubtitles download, metadata fetch, AI call, or private-upload read. An unprepared season returns `{episodes: [], topWords: [], source: "rules"}` with 200. Invalid identity is 400; unsupported language is 501.

Response: `{episodes: [{episode, targets}], topWords, source: "rules"}`. Targets have the same fields as [episode targets](./get-episode-targets.md). Each episode's scores include all cached current/future episodes, weighted by `0.7 ** episodesAway`; earlier episodes are excluded. `episodesAway` locates the next matching episode, relative to the row's episode number. Missing cached episodes are omitted, not guessed. `topWords` contains up to five rules-ranked words by summed undiscounted season score, for the watchlist. Known and show-suppressed lemmas are excluded from both lists. No minimum fillers.

The watchlist quietly omits this optional preview when no public profile is cached. Preparing an episode's target list populates its profile; private simulation uploads never enter this shared cache.
