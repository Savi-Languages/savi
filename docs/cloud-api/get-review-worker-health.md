# GET /v2/review-worker/health

Public content-free liveness of the durable worker: HTTP200 healthy or503 stalled/unavailable. Heartbeat is the oldest loop-start timestamp across analysis and ingestion lanes; five minutes makes it stale. This does not prove provider billing health. See [operations](../operations/review-worker.md).
