use super::*;
#[test]
fn observing_cutover_invalidates_once_and_fences_in_flight_reads() {
    let cache = DeckCache::default();
    let generation = cache.revision_generation();
    cache.cache_revision("u", 4, generation);
    cache.cache_revision("other", 7, generation);
    cache.observe_imported("u");
    cache.cache_revision("u", 4, generation);
    assert_eq!(cache.knowledge_revision("u"), None);
    assert_eq!(cache.knowledge_revision("other"), Some(7));
    cache.cache_revision("u", 5, cache.revision_generation());
    cache.observe_imported("u");
    assert_eq!(cache.knowledge_revision("u"), Some(5));
    for index in 0..100 {
        cache.observe_imported(&format!("account-{index}"));
    }
    assert!(cache.imported.lock().unwrap().len() <= MAX_ENTRIES);
}
#[test]
fn invalidation_cannot_be_undone_by_an_older_in_flight_read() {
    let cache = DeckCache::default();
    let generation = cache.revision_generation();
    cache.cache_revision("u", 1, generation);
    cache.cache_revision("other", 7, generation);
    cache.invalidate_knowledge("u");
    cache.cache_revision("u", 1, generation);
    assert_eq!(cache.knowledge_revision("u"), None);
    assert_eq!(cache.knowledge_revision("other"), Some(7));
    cache.cache_revision("u", 2, cache.revision_generation());
    assert_eq!(cache.knowledge_revision("u"), Some(2));
    cache.expire_knowledge_revision("u");
    assert_eq!(cache.knowledge_revision("u"), None);
}
