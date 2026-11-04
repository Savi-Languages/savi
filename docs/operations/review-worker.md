# Review worker health

The draft exposes `GET /v2/review-worker/health` separately from process liveness.
It returns only a status: HTTP 200 `healthy`, or HTTP 503 `unavailable`, `stalled`,
or `storage_unavailable`. No account IDs, subtitle text or provider secrets are
returned. The shared PostgreSQL heartbeat advances monotonically every 30 seconds
per active lane; a five-minute gap is stale. A hung lane is recovered through its
four-minute job lease. The heartbeat records the oldest loop-start timestamp across all four analysis
lanes and the Reading ingestion lane. A dead lane therefore makes health stale;
healthy does not establish provider billing health or individual job progress.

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

## Analysis-start allowances

`SAVI_REVIEW_ACCOUNT_DAILY_ANALYSES` defaults to 200 and
`SAVI_REVIEW_GLOBAL_DAILY_ANALYSES` defaults to 1,000. Both accept 0–10,000;
zero prevents new starts. PostgreSQL migration 0031 reserves each leased start
atomically across instances. Retry attempts consume another start; a replay of
one lease and polling an existing Brainbase receipt do not. A crash does not
refund a possibly billed attempt. Reservation metadata expires after 30 days.

Background preparation can use at most three quarters of each allowance, leaving
capacity for actual hovers. Hovering a line waiting on the background allowance
wakes it to use the reserved capacity. Exhaustion retains the job, resets no
knowledge, consumes no failure retry, and resumes at the next UTC day; Review
shows the limit separately from an empty/failed episode. Existing completed
analysis and known-word corrections do not need another inference start.

These are **request-start caps, not measured tokens, credits, or a dollar cap**.
One normal start can use up to three provider routes and a verification pass;
each request has an 8,192 output-token allowance. Brainbase also retains its
separate ten-start/account/hour limit. Measure representative episode usage and
configure provider-side spending limits before increasing either cap. The
limits intentionally trade preparation speed for bounded work during rollout.

## Release-specific checks for 0.81.0

Deploy only through the merged-main workflow. Migration files run transactionally;
0036 adds stored generated columns and can lock/rewrite the jobs table. Keep the
previous image available for a reviewed rollback, but do not drop new evidence
or migration tables to roll back code. The feature stays opt-in.

Import the reviewed private baseline once after deployment, verify its record
count and marker, then verify Known/Return to learning on an existing user item.
Do not import from a preview: previews share production storage. Keep provider
and daily-start limits in place. Primary-provider synthetic tests do not validate
fallback billing. Brainbase is optional and has not been revalidated as the final
production transport. Monitor worker health and database/hosting traffic separately.

The reviewed rollout explicitly includes one warm instance with unthrottled CPU for background processing. Merging this configuration incurs idle compute charges. Migration 0028 builds a nonconcurrent index on learning_actions; 0035 backfills Reading source cursors; 0036 rewrites jobs and initializes old created_at values at migration time. A baseline cutover invalidates existing analysis once, then daily allowances bound reprocessing.
