# `GET /v2/reading/align/{id}`

- **Handler:** `crates/savi-daemon/src/reading_tools/alignment.rs::alignment_status`

Read a local alignment job using its UUID and the same verified owner JWT
used to [start it](post-reading-align.md). An invalid UUID returns `400`;
a job outside the owner's namespace or missing locally returns `404`.

The response contains the job `state` and can include `message` and
`progress`. A completed job also includes `result` with `sentences`,
`aligned`, and `total`. Matched sentences carry millisecond timings and
word spans. Unmatched sentences remain untimed.

A running job with no progress for four hours reports failure and removes
its private inputs. Use a new UUID to retry failed alignment.
