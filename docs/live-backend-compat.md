# Preserve the live backend contract on main (SV-61 prerequisite)

## Why this change is necessary

On October 9, 2026, all production traffic served revision `savi-cloud-mobile-d5a601c0`. Its source is not an ancestor of main. A main-based egress release would remove seven registered paths (nine HTTP method/path combinations) used by existing desktop/phone clients: tokenize, episode study, dictionary, rich review cards, Reading list/create, Reading get/update, and Reading evidence. It would also lose the distinction between timed and untimed saved review text.

This prerequisite reconciles only those existing live surfaces with current main, preserving main's newer engagement filtering, frequency fixes and other code. It does not import the native-mobile or Reading UI branches wholesale. The egress controls are a separate dependent PR.

## Source boundary

The shared pure `savi-study` crate, study and Reading handlers, existing Reading DDL, and API contract tests come from production source `d5a601c0`. The four Reading Store methods and migration registration are inserted into current main's store without replacing its other methods. The timed/untimed WatchItem contract is carried forward, with its existing tests. The original dictionary/data attribution files are retained. The daemon remains unchanged; consolidation of duplicate presentation modules is outside this compatibility release.

`0026_reading.sql` already exists in the deployed source and uses CREATE TABLE/INDEX IF NOT EXISTS. It becomes tracked on main here so clean databases can support the same handlers. No existing production table shape or learner data is intentionally changed, no JSONB migration is introduced, and no production migrations were run during preparation.

## Verification and release

- A route guard asserts the nine existing method/path combinations require authentication rather than becoming 404s. Run it against the main-based egress branch to reproduce the missing routes.
- Existing study/Reading tests cover dictionary-only rendering without an AI provider, explicit AI generation, input validation, account isolation, idempotent create, progress conflicts and non-mutating vocabulary evidence.
- A loopback-only PostgreSQL test checks Reading ownership, duplicate creation, and concurrent progress updates with exactly one winning version.
- Existing main API/PostgreSQL/settings tests and the dependent egress consistency tests must pass on the combined source.
- Only repository workflows may deploy after user-controlled merge. No local checkout or feature branch is deployed to production.

Merge this prerequisite before the egress PR. After the prerequisite merges, retarget/rebase the dependent PR onto main if GitHub has not done so automatically. The currently installed desktop/Pixel integration build is a separate 0.79.0 line and is not downgraded to main's older client feature set.

## October 11 review follow-up

Reading list/get/create/update now use unnamed SQL statements. A loopback PostgreSQL regression preloads 4,096 conflicting pooler statement names, exercises all four methods including duplicate create, and checks that no names were created or cleared. It fails before the fix with `prepared statement already exists` and passes after it. The ownership/concurrent-progress regression remains required.

CLAUDE.md now documents the temporary shared-study duplication. Consolidation is tracked in [SV-62](https://linear.app/tianxiao-cao/issue/SV-62); this compatibility release does not silently refactor daemon behavior.

Independent follow-up review used Claude Code CLI `claude-opus-5-5`: no code-level blockers in the incremental fix. Its conditional fixture concern is already covered by `connect_for_tests` using a one-connection pool. The test is a real PostgreSQL protocol regression, not a full Supavisor simulation. Existing store queries use the same unnamed-statement approach.
