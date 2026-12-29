use super::*;

/// Every input that changes the answer must change the key. A collision
/// here is not a stale number — it is one user's vocabulary served to
/// another, or a 90-day gain row labelled 7-day.
#[test]
fn the_key_separates_users_languages_and_cutoffs() {
    let base = distribution_key("u", "es", &[1, 2]);
    assert_ne!(base, distribution_key("v", "es", &[1, 2]), "user");
    assert_ne!(base, distribution_key("u", "ja", &[1, 2]), "language");
    assert_ne!(base, distribution_key("u", "es", &[1, 3]), "cutoffs");
    assert_ne!(base, distribution_key("u", "es", &[1]), "cutoff count");
    assert_eq!(
        base,
        distribution_key("u", "es", &[1, 2]),
        "same question, same key"
    );
}

/// The separator must not be forgeable out of the fields themselves —
/// otherwise a crafted user id could address another user's entry.
#[test]
fn fields_cannot_run_together_into_another_keys_bytes() {
    assert_ne!(
        distribution_key("a\u{1f}es", "x", &[1]),
        distribution_key("a", "es", &[1])
    );
}
