# POST /v2/study/coverage

Authenticated read-only refresh for vocabulary labels on cached episode annotations.
Body: `{lang, terms: [{lemma, surface, reportable}], previous?: string}`. Terms are
client-deduplicated analyzer results; they are not writes or proof of mastery.
Only the authenticated account's server projection determines the labels.
Maximum 10,000 terms, 1,000 UTF-8 bytes per field, 500,000 bytes total and 128
bytes for previous. Unsupported languages and oversized input return 400.

Response: `{revision, labels?: [{bucket, status?}]}` in input order. Null bucket
clears the prior bucket. Status is an optional capability supplied by backends
with the Reading knowledge bridge. When previous matches the hash of the current
relevant labels, labels is omitted. The client must have that exact prior result;
an unrelated or absent revision is not permission to use stale labels.

No transcript text, readings, compound parts or synthesis report is returned.
No transcript retention, AI calls, events, migrations or shared learner cache.
Existing projection caching bounds cross-instance freshness; same-instance writes
invalidate it. Local explicit corrections refresh immediately. Clients pause when
hidden or minimized and poll at most once per minute while the player is shown.
Legacy backends returning 404/501 are probed at most every five minutes; clients
never replace a failed automatic probe with a full-transcript download. Explicit
corrections/retry may reanalyze against the legacy endpoint until rollout completes.

The full study endpoint remains backward compatible; synthesis and flagLemmas are
still computed afresh when their consumers request a study report. Player overlays
update token labels only and are not reused as a refreshed synthesis report.

Cloud responses negotiate gzip through tower-http. Clients without Accept-Encoding
gzip receive the original representation. Private results must not be CDN-shared.

## Release and validation boundaries

Every term must have a non-empty lemma; a malformed term rejects the batch with 400. Client callers must omit empty-lemma tokens. Client polling/backoff behavior described above belongs to #72; gzip is supplied by prerequisite #85. This route is draft/unreleased. The endpoint was authorized in the implementation discussion; the split changes its review boundary, not that authorization. Version alignment and Reading-aware status reconciliation remain release gates.
