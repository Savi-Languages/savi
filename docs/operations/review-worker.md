# Scheduled Review preparation

The API scales to zero. It accepts and stores opted-in requests in PostgreSQL.
It runs no polling loop. A scheduler starts a finite task with the same
release image. There is no public execution endpoint. The web deploy and its
health probe neither provision the schedule nor start work.

## Release checklist

1. Deploy the API first. Confirm successful schema migration and a successful
   `GET /v2/review-worker/health`. Keep both API and preview revisions at zero
   minimum instances with CPU throttling. Never point test jobs at this store.
2. In a dedicated job, pin the exact released image digest. Override the
   command with `savi-cloud` and the sole argument with `review-drain`. Set
   `SAVI_DB_APPLICATION_NAME=savi-review-worker`. A service revision,
   a preview role, a memory build or development authentication must fail.
   Do not set `K_SERVICE`. Use one task and no immediate scheduler retries.
3. Use the same PostgreSQL session pool and secret references as the API for
   authentication, key decryption and configured AI providers. Do not copy
   values into command lines or logs. Reserve up to three pool connections
   for the task within the total connection budget. Verify the seal key and
   account and global analysis quotas before enabling any recurring work.
   A learner's configured keys take priority in the strong AI lane. The
   optional Brainbase integration has its own provider and receipt settings.
4. Run the job against isolated fixtures before release. In production,
   require operator approval of the cadence, budget and job identity.
   For Cloud Run, use a dedicated scheduler identity with permission to
   invoke only this job. Use a task timeout of five minutes. Start with a
   schedule every five minutes and monitor backlog and execution cost.
   More frequent runs reduce latency but can cause overlapping tasks.
   Review the schedule if using Brainbase, whose receipt deadline is ten
   minutes. Keep it short enough to accommodate a delayed first poll.
5. After each release, update the job to the compatible API image before
   resuming the schedule. For rollback, pause future executions, wait for
   active claims to finish or expire and check schema compatibility first.

For command overrides see the [container configuration][config]. For
invocation and identity setup see [scheduled executions][schedule].
An equivalent local scheduler can run the same executable without Cloud Run.

[config]: https://docs.cloud.google.com/run/docs/configuring/jobs/containers
[schedule]: https://docs.cloud.google.com/run/docs/execute/jobs-on-schedule

## What a run does

Each invocation advances at most one Reading ingestion batch, then attempts
one hover-only claim and three general claims. An empty batch exits. The
coordinator has a 210-second deadline. PostgreSQL leases expire after four
minutes and fence stale writes. Retry times are lower bounds. The next
scheduled run can pick up eligible jobs, expired leases and provider receipts.
An interrupted blocking call can finish after cancellation. Never manually
replay a provider request with an unknown billing outcome.

## Monitoring and recovery

- Monitor scheduler delivery, latest successful execution, exit status,
  duration, pending work and provider failures. Missing executions require
  investigation even if the HTTP service is healthy. Inspect job logs by
  execution ID without exposing transcripts or credentials.
- A successful batch records its completion time, including an empty batch.
  The public probe reports HTTP 200 and `healthy` for five minutes after a
  completion. Before the first completion or after five minutes it reports
  HTTP 200 and `idle`. The probe does not dispatch jobs or assert frequency.
  HTTP 503 and `storage_unavailable` indicate a failed database read.
- The authenticated Review list sets `workerReady` after a completed batch.
  Without a completion in the last 15 minutes, the app pauses new opt-ins,
  tells existing participants that work is waiting and still allows opt-out.
  An idle HTTP status alone never disables the setting.
- If jobs remain queued, check schedule, identity, revision, database
  connectivity, global limits, account consent and provider configuration.
  A successful execution can include deferred or failed individual analyses.
  Honor paused work. Never alter opt-ins, lease tokens or billing receipts
  to unblock a job. Disable the schedule to stop new work.
