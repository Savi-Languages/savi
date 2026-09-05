# Netflix CSV import (#44)

Based on PR #45 (commit 7d816ef) for TV/movie metadata; no duplicate movie API implementation. It must land before this branch. Shared media identity helper is identical to the target-word prerequisite.

1. Evidence: Netflix supplies profile viewing activity, not measured attention, audio language, or timestamps. Existing sessions cap at five minutes; current chart buckets discard provenance. Existing cloud history is account-scoped. Events have globally unique UUIDs.
2. Outcome: upload CSV, choose stable Netflix profile label, date interpretation, watched language and historical timezone, preview each row, resolve/skip ambiguous entries, import without encounters or review changes. Missing runtime requires input. Duplicate CSV rows remain separate viewing records, not claims of distinct full watches.
3. Path: parse locally; resolve unique exact metadata matches or user choices; store each mapping independently in roaming settings; compare historical capture sources on +/-1 calendar day, requiring confirmation when identity is unknown. Emit one atomic batch per viewing record, deterministic UUIDv5 chunks <=5 minutes. IDs include Savi account + Netflix profile + original title + normalized date + duplicate ordinal + chunk. Queue locally before cloud delivery. Queued import batches are account-bound.
4. Integrity: the first imported interpretation remains immutable; repeated rows are no-ops even when metadata changes. Partial delivery cannot split a record because the normal event ingestion batch is transactional. Every chunk has the same date anchor; source retains explicit date and record id. UI reports queued versus synced separately. Changes to profile/date format/language/timezone invalidate preview. Failed history lookup blocks import rather than silently losing deduplication. No quota-based truncation of candidates/history.
5. API: add authenticated GET /v2/history/sessions (max31-day windows, explicit over-cap errors) for reconciliation. Extend /v2/stats/engagement with separate date-only importedDays; existing buckets/totals/speech/streaks stay measured. Daily charts stack muted imported estimates; hourly charts exclude imports. No new event stream or database table. No production writes/migrations/deployment in this task.

Verification: CSV/locale/UUID/account/timezone fixtures, import batch retry tests, authenticated history tests, estimate-vs-measured aggregation tests, UI typecheck/build, browser preview/match/import/re-import and chart visual checks. Measured sessions arriving after an import are a follow-up reconciliation problem; existing imported records are not silently deleted.

## Automatic catalog matching follow-up (2026-09-05)

User requested replacing repeated manual matching with reusable code. Work remains on
`codex/netflix-import`; the integration build is updated after verification.

1. Current failure: exact titles, explicit season assumptions, and movie fallback
   reject alternate titles, named episodes, and catalog arc names in real exports.
2. Acceptance: unique provider-backed identities resolve automatically; alternate
   versions, unknown seasons, and failed metadata requests stay for review.
3. API plan: add `show.aliases` and `show.seasons` (number, name, episode count,
   air date) to the existing authenticated season metadata response; add episode
   `airDate`. TMDB details use `append_to_response=alternative_titles`. No new route
   or schema migration. These additive fields preserve existing consumers.
4. Keep the new resolver scoped to Netflix. Bound candidate/split/season searches,
   reuse promises per preview, and never infer watched language from original
   language. Never rewrite CSV title/date/ordinal or deterministic event IDs.
5. Tests first: aliases, punctuation, named episodes, arc labels, omitted seasons,
   release years, future seasons, multiple versions, specials, upstream failures,
   and lookup caching. Compare real CSV coverage without saved manual mappings,
   then rebuild the local desktop and verify preview/import idempotency.

A hardcoded list of personal title substitutions would hide these recurring
failures. Catalog evidence is reusable across users and can fail safely when
providers disagree. Approximate title similarity alone is never an auto-match.

Verification: 20 new resolver regressions, 575 UI tests and 335 cloud tests pass.
The real 475-row subset resolves 393 rows without saved mappings (zero upstream
errors on the measured run). Remaining ambiguous versions and different episode
translations deliberately stay unresolved. Existing per-title user mappings are
reused as series choices only when all saved choices agree; they never imply a
season number for future seasonless rows. Original CSV record IDs remain intact.

Provider references: [TV details](https://developer.themoviedb.org/reference/tv-series-details),
[alternative titles](https://developer.themoviedb.org/reference/tv-series-alternative-titles).

Claude CLI review was attempted but unavailable: its OAuth session had expired.
Local review and regression tests covered false remake selection, repeated lookup
caching, API compatibility, and original import ID preservation.

## Grouped review (2026-09-05)

Requested UI: one expandable row per show or film, with its viewing records
inside. Replace global episode pagination with title search, a review-only filter,
and per-show counts. Group confirmed identities by media type and catalog ID;
attach unresolved records to a display group only when the source title maps to
one confirmed series. This is presentation, never evidence for a new match.
Keep remakes distinct and keep original record indexes/IDs for every edit.

Missing runtimes can be filled with one user-entered estimate per show. Apply it
only to missing, unskipped records; retain known runtimes and imported events.
Test expansion, filtering, original-index actions, remake separation, and bulk
runtime selection. No endpoint or schema change is required. Verify the desktop
with the real file and preserve the 413 previously imported records.

AI recommendation: use the existing authenticated server `/v2/ai/chat` proxy
and configured provider keys for candidate suggestions, grouped by show. Supply
catalog IDs and episode names, require a bounded structured answer, and validate
all returned IDs against the supplied catalog. Cache by input/catalog version;
ask for one review per show. AI can reconcile alternate translations, but cannot
recover which remake or audio language was watched from Title/Date alone.
Use catalog/broadcaster data for runtime or an explicitly labeled estimate,
not an invented AI duration. AI-assisted matching is a proposed follow-up, not
part of this UI change.


## AI-assisted catalog review (2026-09-05)

User approved the follow-up. Reuse authenticated POST `/v2/ai/chat` with the
existing server provider keys and quality profile. No route, schema, or key
storage changes. Query at most five catalog titles and eight seasons per title;
limit each show request to 100 unmatched rows, 400 candidates, 60 KB of input,
and 4,000 output tokens. Send titles and catalog candidates, excluding account,
profile, viewing dates, and already-resolved records. Apply viewing-date filters
locally. Successful requests are cached for the current preview; failures retry.

The model may propose only supplied catalog identities. Runtime is read from the
catalog. Invalid IDs, unknown/repeated row indexes, conflicting repeated-title
choices, truncated answers, and ambiguous numbered episodes are rejected.
Suggestions show episode evidence and checkboxes in each expanded show. Applying
selected matches saves normal identity settings; importing remains a separate
action. Account/file changes invalidate requests; row edits discard stale panels.

Verification covers response validation, request caching/retry, review before
apply, busy controls, and changes while a request is in flight. Desktop testing
uses the existing local test backend, preserving its imported viewing history.


## Evidence for numbering changes (2026-09-05)

The initial AI shortlist discarded numbered records before the model could examine
alternate ordering. Broaden numbered-record retrieval to all catalog seasons
(with the existing eight-season limit) and add nullable episode descriptions to
the existing season response. Add authenticated `/v2/ai/research` using the existing
OpenRouter key and its bounded web plugin; return provider citations, not generated
URLs. No database or import event changes. Keys remain on the server.

Investigations are cached per preview and supplied to the existing matching call.
Across-numbering proposals need citations present in research results and one
unambiguous candidate series. Remake ambiguity and missing season ambiguity remain
blocked. UI shows research even if no single catalog match can be established,
labels numbering changes, and leaves them unchecked. Applying/importing remain
separate. Research failure must not silently become a model-memory guess.

Real evidence: the 99.9 catalog contains two unnamed specials (66 and 52 minutes),
while the CSV has one S3E1 record. Broadcaster information confirms a 2021 special
but does not by itself prove which catalog part covers that complete CSV record.
Do not hardcode a mapping or silently import just one part. The research must
explain this uncertainty if a full-record match cannot be established.

Tests cover sourced proposals, missing/invented citations, ambiguous remakes,
retaining split-special research, default-unchecked review, authenticated research,
input limits, upstream citation parsing, and nullable description serialization.
Claude CLI advisory review remains unavailable from the earlier expired OAuth
session; local review and regression tests are the verification path.
