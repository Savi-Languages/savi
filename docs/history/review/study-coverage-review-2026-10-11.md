> **Historical evidence.** These results apply to the revision and environment tested.

# Study coverage review, October 11

This is the historical report for the original branch. The 0.86.7
integration now runs locked default-feature checks in the shared Tests
workflow on main and manual dispatch. For the current contract, see
[Conditional coverage](../../cloud-api/post-study-coverage.md).

Final implementation: `077a811a`, after independent read-only Claude Code CLI
Opus 5.5 reviews. No remaining P1/P2 in the final evidence/cache review.

- Terms are reused by account/language/content identity, with one bounded resend
  on cache miss. Unchanged labels avoid reconstruction and response payloads.
- Coverage memory is capped globally and per account. Evidence retains one parsed
  map rather than a duplicate snapshot, capped at 64 entries and 16 MiB.
- Knowledge changes invalidate only the account. Explicit refresh also works
  across instances; projection invalidation preserves incremental catch-up.
- Initial annotation, Reading and refreshed labels share grammar neutrality and
  evidence rules. Malformed optional Anki data falls back to open-world labels.
- The review's alleged `restore_snapshot` route does not exist. Codex verified
  actual evidence writers (`put_knowledge`, baseline `put_setting`). The final
  review confirmed the projection cache marks entries dirty, not full replay.

Local verification: three evidence-cache tests, two coverage-cache tests, eleven
study integration tests and four Reading tests pass. Earlier full cloud library
suite passed; the dedicated PR workflow independently runs default all-target
compilation and cloud/API/study/Reading compatibility tests, without secrets or
production access. Physical client checks belong to #72, not this backend PR.

Version 0.80.0; ASB #54 companion. Merge #86 then #85 before this endpoint. The
API is not deployed by local tests. Passive cross-instance changes retain the
existing bounded source TTL; explicit knowledge refresh bypasses it. A write can
fence another account's in-flight evidence load, but does not evict its cached
entry. This is a small accepted performance cost, not cross-account data leakage.
