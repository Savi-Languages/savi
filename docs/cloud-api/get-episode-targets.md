# GET /v2/episodes/{tmdb}/{season}/{episode}/targets?lang=ja

Authenticated, account-scoped attention list for a TV episode. Playback/capture do not wait for this request.

The cloud fetches OpenSubtitles with the user's saved keys and builds a reusable public profile. Private subtitle uploads are deliberately ignored here. Missing key: 412; missing subtitles: 404; exhausted quota: 429; provider failure: 502; unsupported analyzer: 501. Invalid numeric identity: 400. These failures never change playback or learning events.

Response: `{profileHash, deckVersion, targets, source, generatedAtMs, retryAfterMs, timing}`. Each target has `lemma`, nullable `reading`/`gloss`, `reason`, `count`, `firstAtMs`, `firstCueIndex`, `exampleCue`, nullable `band`, `recall`, `score`, and `episodesAway`. `timing` is `approximate-provider-cues`: never use these timings as proof of hearing a word. Match actual player cues through the analyzer.

Known words are excluded using the combined explicit-known/Anki evidence and FSRS bucket projection. Candidate scores use occurrence count × remaining recall probability × frequency usefulness; missing language frequency data is neutral. Forty candidates enter one validated AI call, yielding up to twelve displayed targets without a minimum. AI can remove/enrich candidates but cannot invent words or alter scores. Proper-name case heuristics do not apply to German nouns.

`source` is `ai` or `rules`. Rules use deterministic scores and embedded JMdict glosses for Japanese. Other languages, or unknown dictionary entries, may have a null gloss; clients display availability honestly. AI failure falls back to rules and carries a five-minute `retryAfterMs` deadline. This cooldown is not a cached permanent failure.

`episode_profiles` persists public profiles. `episode_targets` keeps one current response per user/language/episode, including a content hash and a version containing the projection code version, sequence AND event row count, scoring version, and UTC evaluation day. Successful AI responses survive restarts. In-process generation is single-flight through a bounded striped lock set; different service instances may race provider generation, but stale versions are never served as current. Target reads revalidate the projection against the store, so explicit-known changes propagate across instances.

The pre-watch UI pins its current list during playback and disables replacement until paused. No target read appends learning events or exports Anki cards.

Selection excludes both explicit known evidence (including target dismiss-as-known) and show-scoped `target_dismissed_not_this` actions. Accepting a target does not change vocabulary knowledge.

The AI context includes known-word counts by frequency band and best-effort show title/genres. Candidate `supersense` is optional domain metadata. Missing show metadata does not fail selection. Scoring/cache version `targets-score-2` invalidates older AI picks when this context changes.
