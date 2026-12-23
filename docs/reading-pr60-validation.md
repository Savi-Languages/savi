# PR #60 refresh: show-reading sync

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

## Scope

Merged `main` at `20387b254` into the existing Reading PR without rewriting its history. Resolved version conflicts at the PR's 0.60.0 version, kept the shared icon components from main, and retained the Reading/Spotify timed-playback guards. Updated the remaining reader glyphs and their browser assertion to match main's icon contract.

Ported the backend-only `episode-reading-v1` contract from the tested show-reading branch. No native shell or newer playback feature was copied into this foundation PR. The installed desktop/phone builds remain untouched.

## Regression and persistence evidence

The new episode provenance test was first run against the original PR backend and failed: a successfully created document returned `source: null`. The compatibility patch passes that test and advertises its capability only once source preservation is implemented.

Coverage checks episode source/cues, immutable identity, preview text, optional fields, bounded metadata/timestamps, old-client timestamp preservation, account separation, and stale-version rejection. The PostgreSQL test ran against a newly initialized local PostgreSQL 16 database bound to loopback. It applied migrations twice, persisted an episode and progress, then used a separate connection to verify the full document, preview, timestamps, and bookmarks. It did not use production credentials or data.

## Current local results

- Cloud default suite: 385 passed, zero failures or ignored tests. This run preceded the final optional-source-fields case; that case passed in the seven-test Reading run below.
- PostgreSQL configuration: all seven Reading route tests passed, plus the isolated PostgreSQL persistence test (actually run with a local test URL, not skipped).
- Cloud default and PostgreSQL feature sets: all-target compilation checked.
- Shared UI: 784 tests passed. Desktop TypeScript: 48 tests passed.
- Workspace TypeScript checks, 63 script tests, synchronized version check, and production web/service-worker build passed.
- Eight browser checks passed on desktop and small-phone Chromium: import/export, library error/retry, dictionary, playback, saved progress, bookmarks, seek, and chapter navigation.
- `git diff --check` passed.

## Review

A read-only Claude critique examined the compatibility module. Its store-isolation and stale-summary questions were checked against both store implementations and the persistence tests. Its claim that omitted optional source fields fail deserialization was disproved by a passing route regression. Existing clients send the entire progress object; PUT replacement semantics are now explicit in the API documentation, while only the newly introduced optional timestamps preserve omitted values. Request size is bounded at the router. No new partial-update protocol, timestamp clock policy, language normalization, or unrelated study behavior was introduced.

## Release gates

These are local results, separate from GitHub CI. The PR remains unmerged until the user reviews and merges it. No production revision or traffic change was made. The live laptop → phone → laptop show-progress test must follow deployment of the merged backend through the repository workflow. Current native binaries were not replaced with this older foundation branch merely to test backend code.
