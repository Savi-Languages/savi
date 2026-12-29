use super::*;

#[test]
fn a_truncated_episode_gist_is_returned_but_never_cached() {
    // Worse than the explain case: the gist feeds build_explain_prompt,
    // build_segment_prompt AND build_prompt, so a cached fragment degrades
    // every AI call for the episode — and gist_cache_key is derived from
    // the transcript, so the poisoned key is stable forever.
    let cache = tempfile::tempdir().unwrap();
    let out = gist_against(
        serde_json::json!({
            "text": "A detective drama set in Osaka. The lead is",
            "provider": "openrouter", "model": "qwen", "truncated": true
        }),
        cache.path(),
    );
    assert_eq!(
        out.as_deref(),
        Some("A detective drama set in Osaka. The lead is")
    );
    assert!(
        cached_files(cache.path()).is_empty(),
        "a truncated gist must leave the cache untouched, got {:?}",
        cached_files(cache.path())
    );
}

#[test]
fn a_complete_episode_gist_is_cached() {
    let cache = tempfile::tempdir().unwrap();
    let out = gist_against(
        serde_json::json!({
            "text": "A complete three-sentence summary of the episode.",
            "provider": "openrouter", "model": "qwen", "truncated": false
        }),
        cache.path(),
    );
    assert_eq!(
        out.as_deref(),
        Some("A complete three-sentence summary of the episode.")
    );
    assert_eq!(
        cached_files(cache.path()).len(),
        1,
        "the finished gist is cached"
    );
}

#[test]
fn a_truncated_explanation_is_returned_but_never_cached() {
    // The cache has no TTL and no invalidation, so persisting a fragment
    // would serve that half-sentence for this word forever. Showing it is
    // fine — a cut-off answer beats none — caching it is not.
    let cache = tempfile::tempdir().unwrap();
    let out = explain_against(
        serde_json::json!({
            "text": "It marks surprise, and the speaker is",
            "provider": "gemini", "model": "flash", "truncated": true
        }),
        cache.path(),
    );
    assert_eq!(
        out.as_deref(),
        Some("It marks surprise, and the speaker is")
    );
    assert!(
        cached_files(cache.path()).is_empty(),
        "a truncated reply must leave the cache untouched, got {:?}",
        cached_files(cache.path())
    );
}

#[test]
fn a_complete_explanation_is_cached() {
    let cache = tempfile::tempdir().unwrap();
    let out = explain_against(
        serde_json::json!({
            "text": "A complete, finished explanation.",
            "provider": "groq", "model": "llama", "truncated": false
        }),
        cache.path(),
    );
    assert_eq!(out.as_deref(), Some("A complete, finished explanation."));
    assert_eq!(
        cached_files(cache.path()).len(),
        1,
        "the finished reply is cached"
    );
}

#[test]
fn a_reply_without_the_truncated_field_is_treated_as_complete() {
    // Back-compat with a cloud deployed before this field existed: absent
    // must not read as truncated, or nothing would ever cache again.
    let cache = tempfile::tempdir().unwrap();
    let out = explain_against(
        serde_json::json!({ "text": "Older cloud build.",
             "provider": "groq",
             "model": "m" }),
        cache.path(),
    );
    assert_eq!(out.as_deref(), Some("Older cloud build."));
    assert_eq!(
        cached_files(cache.path()).len(),
        1,
        "absent truncated → cacheable"
    );
}
