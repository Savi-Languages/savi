# POST /v2/watch-review/retry

Account JWT and enabled background review. Retries eligible failed/deferred account jobs, including those outside the recent status sample, and wakes blocked Reading sources. Returns queued count. Does not replay completed jobs or bypass provider start budgets.
