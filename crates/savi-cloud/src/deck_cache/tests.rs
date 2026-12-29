use super::*;

fn deck() -> Deck {
    Deck::default()
}

#[test]
fn a_fresh_entry_is_served_and_a_stale_one_is_not() {
    let cache = DeckCache::default();
    cache.put("u", "es", deck(), HashMap::new(), 0, 0, 0, 1_000_000);

    assert!(cache.get("u", "es", 1_000_000 + TTL_MS - 1).is_some());
    assert!(
        cache.get("u", "es", 1_000_000 + TTL_MS).is_none(),
        "past the TTL the fold must be redone, so a sibling instance's \
             writes land"
    );
}

#[test]
fn invalidating_a_user_leaves_other_users_alone() {
    let cache = DeckCache::default();
    cache.put("u-a", "es", deck(), HashMap::new(), 0, 0, 0, 1_000_000);
    cache.put("u-b", "es", deck(), HashMap::new(), 0, 0, 0, 1_000_000);

    cache.invalidate_user("u-a");

    assert!(cache.get("u-a", "es", 1_000_000).is_none());
    assert!(
        cache.get("u-b", "es", 1_000_000).is_some(),
        "invalidation must not be global"
    );
}

#[test]
fn a_users_languages_are_separate_entries() {
    let cache = DeckCache::default();
    cache.put("u", "es", deck(), HashMap::new(), 0, 0, 0, 1_000_000);
    cache.put("u", "ja", deck(), HashMap::new(), 0, 0, 0, 1_000_000);

    assert!(cache.get("u", "es", 1_000_000).is_some());
    assert!(cache.get("u", "ja", 1_000_000).is_some());
}

/// Single-flight: concurrent builders of the SAME key must contend on one
/// lock, and different keys must not block each other.
///
/// Deliberately a unit test of the mechanism, not an end-to-end race. An
/// endpoint-level version was written first and PASSED with single-flight
/// disabled — the in-memory store's futures never yield, so `tokio::join!`
/// just runs them one after another. A test that cannot fail is worse than
/// none, so the guarantee is pinned where it is actually observable.
#[test]
fn one_build_lock_per_key() {
    let cache = DeckCache::default();

    let a = cache.builder_lock("u", "es");
    let b = cache.builder_lock("u", "es");
    assert!(
        Arc::ptr_eq(&a, &b),
        "same key must share one lock, or folds duplicate"
    );

    let other_lang = cache.builder_lock("u", "ja");
    let other_user = cache.builder_lock("v", "es");
    assert!(
        !Arc::ptr_eq(&a, &other_lang),
        "a language must not block another"
    );
    assert!(
        !Arc::ptr_eq(&a, &other_user),
        "a user must not block another"
    );
}

/// Holding one key's lock must not stop another key being built.
#[tokio::test]
async fn a_held_lock_blocks_only_its_own_key() {
    let cache = DeckCache::default();
    let held = cache.builder_lock("u", "es");
    let _guard = held.lock().await;

    assert!(
        cache.builder_lock("u", "es").try_lock().is_err(),
        "same key is blocked"
    );
    assert!(
        cache.builder_lock("u", "ja").try_lock().is_ok(),
        "another key is free"
    );
}

/// The eviction bound must never grow past the cap, however many users.
#[test]
fn the_entry_count_stays_bounded() {
    let cache = DeckCache::default();
    for i in 0..(MAX_ENTRIES * 2) {
        cache.put(
            &format!("u{i}"),
            "es",
            deck(),
            HashMap::new(),
            0,
            0,
            0,
            1_000_000 + i as i64,
        );
    }
    assert!(cache.entries.lock().unwrap().len() <= MAX_ENTRIES);
}
