use super::*;

#[test]
fn safe_is_deterministic_and_filesystem_safe() {
    // Same id → same key (the whole basis of resume).
    assert_eq!(safe("netflix:80057281"), safe("netflix:80057281"));
    // Path separators and ':' become '_'.
    assert_eq!(safe("netflix:80057281"), "netflix_80057281");
    assert_eq!(safe("a/b\\c"), "a_b_c");
    // ALnum, '.', '-', '_' survive.
    assert_eq!(safe("host.com:my-slug_v2"), "host.com_my-slug_v2");
    // Runs of unsafe chars collapse to a single '_'.
    assert_eq!(safe("a::://b"), "a_b");
    // Spaces/unicode are not filesystem-portable as a *key*, so they fold.
    assert_eq!(safe("Show Title 日本"), "Show_Title_");
    // Never empty; '.'/'..' and all-dot inputs map to a stable placeholder.
    assert_eq!(safe(""), "_");
    assert_eq!(safe("."), "_");
    assert_eq!(safe(".."), "_");
    assert_eq!(safe("///"), "_");
    // No key ever contains a path separator.
    for id in ["a/b", "x:y", "..\\..\\etc", "", "."] {
        let key = safe(id);
        assert!(
            !key.contains('/') && !key.contains('\\'),
            "key {key:?} from {id:?} has a separator"
        );
        assert!(
            !key.is_empty() && key != "." && key != "..",
            "key {key:?} unsafe"
        );
    }
}

#[test]
fn sanitize_keeps_spaces_and_unicode_but_strips_path_chars() {
    // Spaces + unicode survive (Japanese titles must round-trip).
    assert_eq!(
        sanitize("呪術廻戦 第1話").as_deref(),
        Some("呪術廻戦 第1話")
    );
    assert_eq!(sanitize("Breaking Bad").as_deref(), Some("Breaking Bad"));
    // Path separators and ':' fold to a space (then collapse via trim).
    assert_eq!(
        sanitize("Law & Order: SVU").as_deref(),
        Some("Law & Order  SVU")
    );
    assert_eq!(sanitize("a/b").as_deref(), Some("a b"));
    // Leading dot stripped (no hidden files / '..'); trailing dot stripped.
    assert_eq!(sanitize(".hidden").as_deref(), Some("hidden"));
    assert_eq!(sanitize("..").as_deref(), None);
    assert_eq!(sanitize("trailing.").as_deref(), Some("trailing"));
    // Empty / whitespace-only → None (caller falls back).
    assert_eq!(sanitize(""), None);
    assert_eq!(sanitize("   "), None);
    assert_eq!(sanitize("/"), None);
    // The result is always a single component.
    for label in ["a/b/c", ".x", "Law: Order", "  spaced  ", "日本/語"] {
        if let Some(s) = sanitize(label) {
            assert!(
                !s.contains('/') && !s.contains('\\'),
                "sanitized {s:?} has a separator"
            );
            assert!(!s.starts_with('.'), "sanitized {s:?} starts with a dot");
        }
    }
}

// ── Manifest persistence + reload + resume ──────────────────────────────
