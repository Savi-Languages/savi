# Reading cloud rollout readiness

## Confirmed problem

On September 14, the native app successfully authenticated to `https://savi.tianxiaocao.com`, but both authenticated `GET /v2/reading` and `POST /v2/reading` returned 404. The public `/v2/info` identified deployed source `fe13e49279036beb8ad59d19457f6a5ee0e5809f`. Cloud Run reported revision `savi-cloud-00033-wm5` receiving 100% of traffic. That source lacks the reading API.

The client fix at `e6dba3bf` improves the failure and retry state; it does not deploy the missing service. The reading backend and its shared dictionary/study dependency are already present in that commit, which descends from the deployed source. Deployment is pending explicit authorization under the existing no-deploy boundary. No merge is proposed.

## Reviewed change

- Deploy the `savi-cloud` binary from immutable source `e6dba3bf`, built with its production `postgres` feature and the existing Cloud Build configuration.
- Target: project `savi-languages-prod`, region `asia-northeast2`, service `savi-cloud`.
- Adds authenticated account-scoped collection, book/progress and evidence routes, plus shared tokenization/dictionary/card services needed by the native reader. Keeps the existing deployed Spotify support.
- Migration `0026_reading.sql` adds `reading_documents` and an index. It does not rewrite or drop existing data. Keys include account ID; progress updates use optimistic version checks. Startup applies migrations through the existing migration ledger and lock.
- Reading writes store documents and reading progress; they do not implicitly create listening, learning or Anki events. Audio remains subject to the existing device/Drive flow.

## Validation completed

- Four cloud reading route tests: authentication, account isolation, immutable document identity, progress conflicts, chapters, validation and evidence without learning writes.
- Four shared mobile-study tests: dictionary cards, tokenizer text preservation and explicit/account-scoped AI behavior.
- Production PostgreSQL feature compiled with all targets.
- New `postgres_reading` integration test passed against an isolated local PostgreSQL 16 instance: migrations applied twice, idempotent creation, account separation, progress persistence, summary consistency and stale-version rejection. No production database was used for this test; the temporary server was stopped afterward.
- Six failure/retry browser configurations passed. Repository tests, UI/web typechecks and the web build passed. The failure-state screenshot was visually reviewed.

## Execution after approval

1. Recheck live `/v2/info` and Cloud Run traffic so a newer deployment is not overwritten.
2. Export tracked source with `git archive e6dba3bf` to a clean build context. Do not upload the working directory: it contains local QA media and runtime files.
3. Build with `cloudbuild.yaml`, setting `_GIT_SHA` to the full source SHA and `_IMAGE` to `asia-southeast1-docker.pkg.dev/savi-languages-prod/savi/savi-cloud:reading-e6dba3bf`.
4. Deploy the resulting image to `savi-cloud`, preserving existing service configuration and secrets. Verify readiness and migration success before switching production traffic; a no-traffic revision still shares the production database, so creating it is part of the approval boundary.
5. Verify health, source stamp, unauthorized reading access returning 401, and authenticated library GET returning 200. Coordinate an import/progress/reopen check with the native task that owns the signed-in device; avoid duplicate or synthetic learning writes.

## Rollback

Route traffic back to `savi-cloud-00033-wm5` if the new revision fails. Preserve the additive reading table and any new books; do not undo the migration by deleting data. The previous binary ignores that table. Reconfirm the rollback revision at execution time if another authorized deployment has occurred.
