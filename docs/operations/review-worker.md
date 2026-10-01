# Review worker health

The draft exposes `GET /v2/review-worker/health` separately from process liveness.
It returns only a status: HTTP 200 `healthy`, or HTTP 503 `unavailable`, `stalled`,
or `storage_unavailable`. No account IDs, subtitle text or provider secrets are
returned. The shared PostgreSQL heartbeat advances monotonically every 30 seconds
per active lane; a five-minute gap is stale. A hung lane is recovered through its
four-minute job lease. This check establishes that at least one worker loop is
alive, not that every provider is healthy or every queued job is progressing.

Review also shows an unavailable/stalled-service warning outside its collapsed
preferences. Job failures, deferred context and provider budget waits continue to
have their own statuses. Repeatedly retrying analysis cannot start a stopped
worker. Production deployment checks both process and worker health; preview
workers remain off and are not expected to pass the worker check.

## Production monitoring after merge and deployment

Configure a Cloud Monitoring HTTPS uptime check for the deployed service's
`/v2/review-worker/health`, once a minute, with HTTP 200 as the only accepted code.
Attach an alert policy for five minutes of failed checks and an existing verified
operator notification channel. Check for an existing matching monitor before
creating one. Do not invent an email address or claim an alert is active until
its delivery has been verified. This setup is a separate release operation; no
monitor, notification channel or production configuration was created locally.

Google documents the [uptime check configuration and response-code validation](https://docs.cloud.google.com/monitoring/uptime-checks).

## Diagnosis

1. Check process liveness, worker health and deployed revision separately.
2. If no heartbeat exists, verify `SAVI_REVIEW_WORKER=1`, successful migration
   0029 and worker startup. Do not enable workers in a PR preview.
3. For a stale heartbeat, inspect process restarts, database connectivity and CPU
   allocation. Production uses a warm instance with unthrottled CPU through the
   repository deployment workflow. Fix source/configuration through a merged PR.
4. If heartbeat is healthy but a job fails, inspect its reason code. Missing
   provider credentials and billing errors need provider configuration, not new
   analyses. Unknown Brainbase submissions retain their receipt and must not be
   resubmitted blindly.
5. Verify recovery with a synthetic job in isolation, then check production
   heartbeat and existing queue progress. Do not write synthetic learner grades
   or execute mutation tests against a production-connected preview.
