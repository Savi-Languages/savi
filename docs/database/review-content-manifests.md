# review_content_manifests

Migration 0030. Primary key `(user_id,source_id)` and a JSON-serialized TEXT payload holding normalized episode identity, revision, complete analysis ID membership, fingerprint and deleted flag. Compare-and-swap prevents stale replacements; identical replay is idempotent. A tombstone prevents offline re-upload from silently reviving removed content. Source removal retires practice while preserving study history; it is not account-data erasure.
