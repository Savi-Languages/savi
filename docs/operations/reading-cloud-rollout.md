# Reading backend release checklist

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](../README.md#which-docs-to-use)

## Release boundary

Reading is prepared in PR #60. Production releases must come from a PR that the user merges into `main`, followed by the repository deployment workflow. A local build, open PR, installed app, or tagged preview is not a production release. The earlier September 14 direct-checkout rollout procedure is obsolete and must not be reused.

The backend supports account-owned books and versioned progress. The show-reading clients also require the `episode-reading-v1` capability: they retain show identity, subtitle provenance, source cue timing, preview text, and reading timestamps locally until a server advertises support. This prevents an older server from silently dropping metadata.

## Changes under review

- Authenticated collection, document/progress, and evidence routes, plus the shared tokenization/dictionary/card services already included in the Reading PR.
- Optional immutable episode source and source cue fields, preview snippets in summaries, and optional started/last-read timestamps. Existing ordinary books and older clients remain supported.
- Progress writes use account-scoped optimistic version checks. Older clients that omit reading timestamps preserve the saved timestamps.
- Migration `0034_reading_documents.sql` adds `reading_documents` and its recent-items index. It does not rewrite or drop existing data. Show metadata lives in the existing document/summary JSON; no additional migration is needed.
- Reading saves do not create learning, listening, watch-history, or Anki events. This API does not upload audio; audio availability remains subject to the existing device/Drive flow.

## Before merge

1. Resolve against current main and review the final diff and CI results.
2. Run Reading route tests, the cloud suite, and both default and PostgreSQL feature compilation.
3. Run `postgres_reading` with `READING_TEST_DATABASE_URL` pointing to an isolated local database. Verify migration restart, document/source persistence, account isolation, progress previews, and stale-write rejection. Never point this test at the shared production database.
4. Run affected shared UI/desktop tests, TypeScript checks, and Reading browser checks. Local checks and historical hardware checks must be reported separately from current CI and live cross-device acceptance.

## Release and acceptance

1. The user reviews and merges PR #60. The repository workflow builds and deploys merged main; do not deploy local or feature-branch source or promote a preview manually.
2. Verify the workflow result, deployed `/v2/info` source, health, and active production revision/traffic. Report merge, revision creation, and live traffic separately.
3. Using the user's existing authorized account, verify `GET /v2/reading` advertises `episode-reading-v1` and contains the expected show identity and preview fields after a real save.
4. Open a real show episode on the laptop, save a reading/audio position, then reopen it on the phone. Verify text, preview, and position. Repeat in the other direction and exercise an offline/reconnect case. Audio on another device also requires that device to have access to the corresponding recording.
5. Confirm that stale writes are rejected without losing local progress, and unrelated accounts cannot retrieve the document.

Backend previews, when requested through the existing PR workflow, stay at zero live traffic. They share production credentials/database; migrations and writes are still live effects. This checklist does not request a preview or authorize production writes by test fixtures.

## Rollback

Capture the current healthy revision and exact deployed commit at release time. Do not hardcode a historical revision. Any emergency bypass or rollback requires the user's explicit instruction naming the target. Preserve the additive table and saved books; an older binary can ignore them. An older server without `episode-reading-v1` leaves show readings saved locally until support returns.
