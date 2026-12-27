# POST /v2/study/coverage

Authenticated, read-only vocabulary labels for client-cached annotations.
The first request sends `{lang, terms:[{lemma,surface,reportable}], previous?,fresh?:boolean}`.
It returns `{termsKey,revision,labels?:[{bucket,status}]}` in input order.
Subsequent requests may send only `{lang,termsKey,previous}`. If that instance
lost/evicted the account's terms, it returns `{termsKey,termsRequired:true}`;
resend the original terms once. A supplied termsKey must match supplied terms.
The server normalizes the language to its base subtag, as for episode
analysis. For example, ja-JP, JA_jp and ja use the same terms key.
Keys are hashes of ordered terms/language and cache lookups also require the
**authenticated account**. They are not authentication or mastery evidence.

Null bucket/status clears the previous label. Status uses the same evidence
interpretation as Reading: known, studied, encountered, new_to_baseline or
no_evidence; non-reportable tokens have null status. A matching previous revision
omits labels. The client must already hold that exact result. An omitted label
list never authorizes retaining a different result.

## Work and bounds

Every read first obtains a fresh projection/evidence identity. If their content versions match
the cached label entry, reuse labels/revision without rebuilding vocabulary
buckets, scanning the deck, evaluating terms, or rehashing output. Changed inputs
recompute only the supplied terms' buckets and Reading statuses. Source caches
retain their existing freshness contracts: local event/knowledge/settings
writes invalidate. Explicit knowledge edits send `fresh:true` and force source
revalidation even when the write landed on another instance. Other sibling
writes become visible within the Japanese knowledge revision's five-second,
event projection's 60-second, or evidence's five-minute TTL. The one-time
Japanese baseline cutover is immediate: the authoritative import marker fences
the pre-import revision before selecting the projection, so retiring Anki
evidence and applying the Savi baseline happen in the same response. Subsequent
warm reads do not repeat that revision refresh. Snapshot activation/expiry also
invalidates labels even inside those TTLs. No per-request history replay is
introduced beyond the existing projection refresh mechanism.

Term/result cache: 32 entries per instance, four and two MiB per account,
30-minute sliding idle TTL and 12-hour absolute cap, least-recently-used eviction,
eight MiB conservative owned-data budget. Compact typed labels avoid JSON trees.
Source content identities do not retain old full decks and stay stable across
unchanged source-cache reloads. Evidence cache: 64 account/language entries, five-minute TTL,
16 shared load locks; local evidence/settings writes invalidate it. Neither
cache crosses a store/AppState instance. No new database table or migration.

The JSON body can be up to 4 MiB including escape sequences. The language
tag is limited to 32 UTF-8 bytes before normalization. Up to 10,000 terms
can contain 500,000 decoded bytes in total, with a maximum of 1,000
bytes per field. Each lemma must be nonempty. A previous revision can be
up to 128 bytes. A termsKey contains 64 hexadecimal characters.
Unsupported language, mismatched key or malformed limits return 400.
Check each lemma and surface in UTF-8 bytes as well as the total. For a
term over 1,000 bytes, keep the episode annotations and use the full
episode endpoint only on explicit refresh. Never truncate or drop a term.
If Anki or settings cannot be read, episode annotation still uses SAVI
history. The fallback is never cached. Coverage can be retried later.

## Client and compatibility

#72 refreshes on knowledge edits, returning to a visible/active player, or focus.
There is no periodic refresh timer. Focus bursts and in-flight work coalesce.
Hidden/minimized players do no work. Legacy 404/501 gets a five-minute cooldown
and never triggers automatic full-transcript fallback. Explicit edits/retry may
use the legacy full endpoint until rollout. Old coverage clients still work by
sending terms every request; new clients support old responses with no termsKey.

No transcript text/readings/compound parts/synthesis are returned, no AI is
called, and no exposure is recorded. Cached token labels are not a refreshed
synthesis report. Existing response gzip/no-store behavior comes from #85.

Release through user-merged #86 → #85 → #90 and the repository workflow.
Client behavior remains in #72, whose separate dependencies still apply.

Evidence cache retention is capped at 64 entries and 16 MiB, retaining only
snapshot metadata and one parsed vocabulary map. Writes and explicit `fresh`
checks invalidate the affected account's evidence, event projection and knowledge
revision. Concurrent writes fence in-flight
loads. `fresh` also applies when a compact request needs terms resent. Projection
invalidation marks the existing deck dirty for incremental catch-up; it does not
discard it and replay the user's history. Clients preserve `fresh` on resend.
