//! A version-keyed memo with single-flight, for expensive READ responses
//! (SV-26).
//!
//! ## Why this exists next to `deck_cache`
//!
//! `deck_cache` caches the FOLD. That covers every read whose cost is the fold
//! — but not `GET /v2/words/{lang}/distribution`, whose expensive half is the
//! gains row: four bucket maps at PAST cutoffs, which current state cannot
//! answer, so it fetched the whole event log on every single request. Measured
//! on the founder's deck:
//!
//! ```text
//! savi: distribution es — gains fetched 41333 events (22.8s) — UNCACHED
//! savi: projections   es — delta: no new events (1.9s)
//! savi: distribution es — gains fetched 41333 events (27.4s) — UNCACHED
//! ```
//!
//! Two requests, because the Words tab mounts `CoverageBands` twice under
//! `<React.StrictMode>`, and `deck_cache`'s single-flight guards
//! `projections()` only — it never covered this path. So they overlapped and
//! competed for the link and the 5-connection pool, which is why one reports
//! 22s and the other 27s for identical work.
//!
//! ## Versioned, not time-boxed
//!
//! `deck_cache` uses a TTL because a sibling Cloud Run instance's writes are
//! invisible to this process's memory. This cache needs no such window: its
//! value is a pure function of `(user, lang, cutoffs)` and the FOLD it was
//! built from, and that fold's identity is already carried on `Projections` as
//! `(folded_through_seq, folded_rows)`. Stamp the entry with that pair and a
//! hit is EXACT — never stale-within-a-TTL, and invalidated the instant the
//! fold underneath it moves.
//!
//! That also means nothing here re-derives time-dependent numbers: the whole
//! distribution response is time-independent (maturity is a stability
//! threshold, not a retrievability one, and the gain cutoffs are absolute
//! instants the CLIENT names). A response that decayed with wall-clock could
//! not be cached this way — see `deck_cache`'s note on why it caches the fold
//! and not the numbers.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// The identity of the fold a cached response was built from:
/// `(folded_through_seq, folded_rows)`, straight off `Projections`. Both
/// halves, because `seq` alone cannot see a lower-`seq` row that committed
/// late — the same reason the delta fold cross-checks row counts.
pub type FoldVersion = (i64, i64);

/// Bound on distinct cached responses. Keyed by user + language + cutoffs, so
/// a client sending fresh cutoffs every request (the `curl` default path,
/// which derives them from `now`) would otherwise grow this without bound.
const MAX_ENTRIES: usize = 64;

/// A memo of `V` keyed by an opaque string, stamped with the fold it came
/// from, with one build lock per key.
pub struct ReadCache<V> {
    entries: Mutex<HashMap<String, (FoldVersion, Arc<V>)>>,
    /// Insertion order, oldest first — the eviction queue. A plain `HashMap`
    /// has no oldest, and `Projections`' trick of evicting by `folded_at_ms`
    /// isn't available here (entries carry no clock).
    order: Mutex<Vec<String>>,
    builders: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Values actually built, per key. Diagnostics — and the only honest way
    /// for a test to assert that two requests SHARED a build rather than each
    /// doing one. Comparing response bodies cannot show that: a correct
    /// uncached implementation returns identical bodies too.
    builds: Mutex<HashMap<String, u64>>,
}

impl<V> Default for ReadCache<V> {
    fn default() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            order: Mutex::new(Vec::new()),
            builders: Mutex::new(HashMap::new()),
            builds: Mutex::new(HashMap::new()),
        }
    }
}

impl<V> ReadCache<V> {
    /// The cached value for `key`, but only if it was built from the fold
    /// `version` names. A different version is a MISS, not a stale hit.
    pub fn get(&self, key: &str, version: FoldVersion) -> Option<Arc<V>> {
        let guard = self.entries.lock().ok()?;
        let (stamped, value) = guard.get(key)?;
        (*stamped == version).then(|| value.clone())
    }

    /// Publish a value. Counts as a build.
    pub fn put(&self, key: String, version: FoldVersion, value: V) -> Arc<V> {
        let value = Arc::new(value);
        if let Ok(mut counts) = self.builds.lock() {
            *counts.entry(key.clone()).or_insert(0) += 1;
        }
        if let (Ok(mut entries), Ok(mut order)) =
            (self.entries.lock(), self.order.lock())
        {
            if !entries.contains_key(&key) {
                while entries.len() >= MAX_ENTRIES {
                    match order.first() {
                        Some(oldest) => {
                            let oldest = oldest.clone();
                            order.remove(0);
                            entries.remove(&oldest);
                        }
                        // Order and entries disagreeing means a poisoned lock
                        // dropped a bookkeeping step. Clear rather than spin.
                        None => {
                            entries.clear();
                            break;
                        }
                    }
                }
                order.push(key.clone());
            }
            entries.insert(key, (version, value.clone()));
        }
        value
    }

    /// The build lock for `key`, created on first use. Callers await it and
    /// then RE-CHECK the cache: whoever loses the race finds the winner's
    /// value already published and does no work at all.
    pub fn builder_lock(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut guard = match self.builders.lock() {
            Ok(g) => g,
            // Poisoned only if a builder panicked; an unshared lock still
            // yields correct (if unserialised) behaviour.
            Err(_) => return Arc::new(tokio::sync::Mutex::new(())),
        };
        guard
            .entry(key.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    /// Values built for `key` since this instance started.
    pub fn builds(&self, key: &str) -> u64 {
        self.builds
            .lock()
            .ok()
            .and_then(|c| c.get(key).copied())
            .unwrap_or(0)
    }

    /// Values built across every key under `prefix`. Keys carry the request's
    /// parameters (for the distribution, its gain cutoffs), so a caller asking
    /// "how much work did this user's Words tab cost?" wants the family, not
    /// one exact question.
    pub fn builds_with_prefix(&self, prefix: &str) -> u64 {
        self.builds
            .lock()
            .ok()
            .map(|c| {
                c.iter()
                    .filter(|(k, _)| k.starts_with(prefix))
                    .map(|(_, n)| *n)
                    .sum()
            })
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_served_only_for_the_fold_it_was_built_from() {
        let cache: ReadCache<u32> = ReadCache::default();
        cache.put("k".into(), (10, 100), 7);

        assert_eq!(cache.get("k", (10, 100)).as_deref(), Some(&7));
        assert!(
            cache.get("k", (11, 101)).is_none(),
            "a newer fold must miss, not serve stale"
        );
        assert!(
            cache.get("k", (10, 101)).is_none(),
            "same seq, more rows — a late-committing lower-seq row landed"
        );
    }

    #[test]
    fn keys_are_independent() {
        let cache: ReadCache<u32> = ReadCache::default();
        cache.put("a".into(), (1, 1), 1);
        cache.put("b".into(), (1, 1), 2);

        assert_eq!(cache.get("a", (1, 1)).as_deref(), Some(&1));
        assert_eq!(cache.get("b", (1, 1)).as_deref(), Some(&2));
    }

    #[test]
    fn one_build_lock_per_key() {
        let cache: ReadCache<u32> = ReadCache::default();

        let a = cache.builder_lock("k");
        let b = cache.builder_lock("k");
        assert!(
            Arc::ptr_eq(&a, &b),
            "same key must share one lock, or builds duplicate"
        );
        assert!(
            !Arc::ptr_eq(&a, &cache.builder_lock("other")),
            "keys must not block each other"
        );
    }

    #[tokio::test]
    async fn a_held_lock_blocks_only_its_own_key() {
        let cache: ReadCache<u32> = ReadCache::default();
        let held = cache.builder_lock("k");
        let _guard = held.lock().await;

        assert!(
            cache.builder_lock("k").try_lock().is_err(),
            "same key is blocked"
        );
        assert!(
            cache.builder_lock("other").try_lock().is_ok(),
            "another key is free"
        );
    }

    #[test]
    fn rebuilding_the_same_key_does_not_grow_the_eviction_queue() {
        let cache: ReadCache<u32> = ReadCache::default();
        for v in 0..(MAX_ENTRIES as i64 * 4) {
            cache.put("k".into(), (v, v), 1);
        }
        assert_eq!(
            cache.order.lock().unwrap().len(),
            1,
            "one key, one queue slot"
        );
        assert_eq!(cache.entries.lock().unwrap().len(), 1);
    }

    #[test]
    fn the_entry_count_stays_bounded_and_evicts_oldest_first() {
        let cache: ReadCache<u32> = ReadCache::default();
        for i in 0..(MAX_ENTRIES * 2) {
            cache.put(format!("k{i}"), (1, 1), i as u32);
        }
        assert!(cache.entries.lock().unwrap().len() <= MAX_ENTRIES);
        assert!(
            cache.get("k0", (1, 1)).is_none(),
            "the first key must have been evicted"
        );
        assert!(
            cache
                .get(&format!("k{}", MAX_ENTRIES * 2 - 1), (1, 1))
                .is_some(),
            "the newest key must survive"
        );
    }
}
