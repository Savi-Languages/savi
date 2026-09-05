# POST /v2/targets/check

Authenticated, read-only eligibility check immediately before heard-target mining. Body: `{lang, tmdb, lemmas}`; positive TV identity, at most 15 nonempty lemmas, each at most 256 bytes. Invalid input returns 400.

Returns `{account, eligible, autoMineToAnki}`. `account` is the authenticated subject. Eligibility revalidates the projection watermark and excludes combined explicit/Anki/FSRS-known words and show-scoped dismissals. `autoMineToAnki` is true only when the current roaming setting is explicitly true. No provider, subtitle download, AI call, event append, or export occurs here.

The daemon relays the caller's verified owner JWT for this request and compares `account` with the queued job; it stores no cloud credential. A failed check leaves the job retryable instead of guessing eligibility.
