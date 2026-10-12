# PUT /v2/watch-review/baseline

Account JWT. Atomic one-time `{records: Knowledge[]}` import,1–5,000 records and8MiB maximum request. Validates IDs, forms, meaning scopes and provenance; sets the import marker in the same transaction. A repeated import returns imported:false and cannot overwrite later corrections. Never chunk an import. The private1438-record baseline remains local until postmerge release. See [preparation](review-preparation.md).
