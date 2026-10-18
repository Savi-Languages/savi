# PUT /v2/watch-review/baseline

Account JWT. Atomic one-time `{records: Knowledge[]}` import,1–5,000 records and8MiB maximum request. Validates IDs, forms, meaning scopes and provenance; sets the import marker in the same transaction. A repeated import returns imported:false and cannot overwrite later corrections. Never chunk an import. The private1438-record baseline remains local until postmerge release. See [preparation](review-preparation.md).

Reading, episode analysis and study coverage check the authoritative import marker
before selecting their vocabulary projection. An instance's first observation
invalidates its cached pre-import knowledge revision, preventing a response that
discards Anki labels but omits the newly imported Savi vocabulary. Later sibling
corrections retain the five-second knowledge cache bound; study coverage with
`fresh:true` revalidates immediately. The marker cache is account scoped and
bounded; eviction only causes another refresh. No event history is rewritten.
