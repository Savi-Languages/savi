# Reading cloud rollout readiness

## Confirmed problem

On September 14, the native app successfully authenticated to `https://savi.tianxiaocao.com`, but both authenticated `GET /v2/reading` and `POST /v2/reading` returned 404. The public `/v2/info` identified deployed source `fe13e49279036beb8ad59d19457f6a5ee0e5809f`. Cloud Run reported revision `savi-cloud-00033-wm5` receiving 100% of traffic. That source lacks the reading API.

The client fix at `e6dba3bf` improves the failure and retry state; it does not deploy the missing service. The reading backend and its shared dictionary/study dependency are already present in that commit, which includes the deployed Spotify change through the identical cherry-pick `f6656f33` (it is not a Git descendant of `fe13e492`). On September 14 the user explicitly approved this reviewed backend/table rollout. No merge is proposed.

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

## Execution

1. Recheck live `/v2/info` and Cloud Run traffic so a newer deployment is not overwritten.
2. Export tracked source with `git archive e6dba3bf` to a clean build context. Do not upload the working directory: it contains local QA media and runtime files.
3. Build with `cloudbuild.yaml`, setting `_GIT_SHA` to the full source SHA and `_IMAGE` to `asia-southeast1-docker.pkg.dev/savi-languages-prod/savi/savi-cloud:reading-e6dba3bf`.
4. Deploy the resulting image to `savi-cloud`, preserving existing environment/secrets and service configuration apart from the reviewed capacity adjustment below. Verify readiness and migration success before switching production traffic; a no-traffic revision still shares the production database, so creating it is part of the approval boundary.
5. Verify health, source stamp, unauthorized reading access returning 401, and authenticated library GET returning 200. Coordinate an import/progress/reopen check with the native task that owns the signed-in device; avoid duplicate or synthetic learning writes.

## Rollback

Route traffic back to `savi-cloud-00033-wm5` if the new revision fails. Preserve the additive reading table and any new books; do not undo the migration by deleting data. The previous binary ignores that table. Reconfirm the rollback revision at execution time if another authorized deployment has occurred.

## Authorized rollout record — September 14, 2026

- Before deployment, production still reported `fe13e49279036beb8ad59d19457f6a5ee0e5809f`; revision `savi-cloud-00033-wm5` received 100% of traffic. Unauthenticated Reading returned 404.
- Verified the deployed Spotify backend and its regression test are byte-identical in the release source. The ancestry wording above was corrected to distinguish a cherry-pick from a merge.
- Exported only tracked source via `git archive`; no local QA media, credentials or synthetic-auth web build is in the upload.
- Cloud Build: `2cf78d35-e316-412b-b1cb-c10395023390`, full source `e6dba3bf8a824a89b80331563eae3cc9eef2e594`. Build and backend rollout succeeded; native workflow acceptance is recorded below.
- Recorded a secret-free fingerprint of container configuration before deployment to check that image replacement preserves configuration.
- Native task reports the latest reader visual/intensive/audio-tail/night-theme flow passing on both iOS and Android. Authenticated Reading sync and reader-specific native export are separate acceptance checks.

### Rollout critique and capacity adjustment

An independent tool-less Claude review found no migration/schema blocker. Its concrete checks were resolved: Docker includes the new study crate and the release build passed; watch-context listing filters `decision:` keys before its limit, so card-cache rows cannot displace episode decisions; the old migration runner ignores unknown ledger entries, preserving rollback compatibility; tagged revision checks use the direct Cloud Run URL.

The service previously had 512 MiB and concurrency 80. The reader accepts imports up to 16 MiB and parses/serializes copies, so the approved rollout includes a capacity adjustment to **1 GiB, concurrency 8** to reduce simultaneous import memory pressure. Other container settings and secrets remain unchanged. This is a conservative rollout setting, not a load-test capacity claim. Remaining hardening topics include offloading larger synchronous validation/card work, bounding the generated-card cache, and reducing whole-document reads on progress saves.

Cloud Build succeeded. Deployed image is pinned by digest: `sha256:8d3e3d6e2c13b4b86b2fe39bfea13e284f2d714706640bc78e0f5fa71a452a5b`.

### Revision readiness

- `savi-cloud-reading-e6dba3bf` deployed with zero traffic at the tagged Cloud Run URL. Old revision retained 100%.
- Tagged health returned 200/`ok`, info matched the full reviewed source, and unauthenticated Reading returned 401 rather than 404. Production domain still showed the old source at this point.
- A before/after secret-free fingerprint matched all container configuration after normalizing only memory/concurrency to the previous values. The only template annotation difference was the CLI client version.
- No error-severity logs were observed on the new revision at readiness.
- Follow-up critique checks confirmed import work is awaited within the request, the sole new migration is additive, event/core routes are unchanged, and new endpoint/schema reference pages are included. Browser exports retain a default download fallback; a native release is not required for ordinary browser downloads.
- Signed-in tagged endpoint check requested from the native task before moving traffic.

### Production switched

The signed-in Android app session returned 200 with `{books}` from the tagged Reading route and 200 with dictionary entries/kanji/metadata. These checks made no reading/history writes and retained credentials only in memory.

After these gates, traffic switched to `savi-cloud-reading-e6dba3bf` at 100%. The normal domain `https://savi.tianxiaocao.com/v2/info` returned full source `e6dba3bf8a824a89b80331563eae3cc9eef2e594`; health returned `ok`, unauthenticated Reading returned 401, and no error-severity logs were observed in the first post-switch check. Revision `savi-cloud-00033-wm5` remains available for traffic rollback. No main merge or frontend deployment occurred.

The native task is checking normal-domain import/progress/reopen with a real Savi episode separately from the already-passed authenticated route checks.

Rollout mechanism follows the [Cloud Run tagged revision and traffic migration workflow](https://cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration).

### Real native import and playback

On the normal authenticated Android app, the user-authorized real JSON and WAV were selected through the system Downloads picker. Production created `7d27aa3b-91eb-4d35-a55c-3a85bb57ab07` (パリ旅行 · Episode 193 excerpt), four sentences, 13,090 ms, version2 after initial save. Original audio remains local (`audioFileId: null`).

Native playback reached the first intensive boundary at 4,960 ms and presented Continue to next sentence. A fresh production GET confirmed `progress.audioMs=4960`, sentence0, version4. Cloud request logs independently show POST201 and PUT200. No grades, finished state or synthetic learning events were created. Cross-device reopening subsequently passed as recorded below.

### Cross-device acceptance complete

The normal signed-in iOS app opened Reading, synced the library, listed the real episode and reopened all four sentences with Synced status. Production retained the Android 4,960ms/version4 progress before iOS opening. iOS correctly offered Choose audio because the original file stayed on Android and `audioFileId` was null. Native screenshot: `native-real-reading-ios-reopen.png` (native task artifact).

The requested production route, real import, saved progress and cross-device text-reopen gates are complete. The post-playback error-log check still returned no errors. This rollout does not certify physical-device audio, store distribution, unrelated newer native episode-analysis endpoints, or full Ondoku parity.
