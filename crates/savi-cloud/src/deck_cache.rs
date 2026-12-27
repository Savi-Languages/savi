//! The Level-2 projection cache (SV-26, option 1).
//!
//! ## The problem
//!
//! Every review-flavoured read fetched the user's ENTIRE encounter history and
//! replayed it: `GET /v2/review/{lang}/{overview,session}`,
//! `GET /v2/words/{lang}/{proficiency,list}`, and now `POST /v2/gloss`. Opening
//! Review then Stats replayed the log four or five times; the urgency chart
//! took ~3 s on a real deck.
//!
//! SV-40 turns that from a nuisance into a wall. It asks a question **per
//! subtitle line** — roughly 900 an episode — and a full fold each time is not
//! a slowdown, it is unusable.
//!
//! ## Why this caches the FOLD and not the numbers
//!
//! Proficiency is retrievability *at `now`*, which decays continuously; cache
//! the floats and they are stale a second later. The FSRS state underneath
//! (stability, difficulty, anchor) only moves when an event arrives. So the
//! cache holds the folded `Deck` and the vocab buckets, and each read computes
//! retrievability at its own `now`. **Wall-clock time never invalidates
//! anything.**
//!
//! ## The delta fold, and the two guards it needs
//!
//! A write does not throw the fold away — it marks it stale, and the next read
//! folds only the events above the stored `seq` onto the deck already built.
//! Both halves support that: `Deck::fold_more` for FSRS state, and
//! `vocab::aggregate_into` for the bucket accumulators.
//!
//! Neither is safe unconditionally, so `routes::projections` checks two things
//! and falls back to a whole-history replay if either fails:
//!
//! 1. **Ordering.** `Deck::fold_more` is a replay and FSRS is path-dependent,
//!    so a backdated event has to be replayed in its true position. Real
//!    sources: an Anki seed import writes historical events; a device that was
//!    offline pushes a batch older than what already synced.
//!    (`review::delta_fold_tests` pins both the equivalence when events are in
//!    order and the divergence when they are not, so this guard stays
//!    load-bearing rather than becoming folklore.)
//!
//! 2. **Completeness.** `seq` is assigned by `nextval` at INSERT time, but a
//!    transaction holding a LOWER seq can COMMIT after a higher one — so
//!    "everything above the watermark" can miss a row permanently, and no
//!    re-scan would ever find it. Gap detection can't help: `events_seq` is
//!    global across users, so one user's seqs are legitimately sparse.
//!    Comparing ROW COUNTS catches it whatever the cause (see `StreamDelta`).
//!
//! The bucket half needs no ordering guard at all — every accumulator there is
//! a max, a min, a count or a set insert, so a late batch lands identically.
//! Only the FSRS deck is path-dependent.
//!
//! The durable `lemma_state` table stays the follow-up; it plugs in behind this
//! same seam, and it is what makes the fold survive a restart.
//!
//! ## Staleness
//!
//! Bounded by [`TTL_MS`], because Cloud Run may run several instances and an
//! ingest on one does not invalidate another's memory. That is fine here: the
//! gloss decision reads state whose evidence arrives in batches minutes later
//! anyway, and a word you just learned keeping its label for another minute
//! costs nothing. The write path invalidates locally so the common
//! single-instance case is immediate.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use savi_core::review::Deck;
use savi_core::vocab::LemmaAgg;

/// How long a projection may be served after it was folded. Only defends
/// against a sibling Cloud Run instance's writes — local writes invalidate.
const TTL_MS: i64 = 60_000;

/// Bound on distinct (user, lang) projections held. Two dogfooders today, but
/// an unbounded map keyed by user id is how a service leaks memory forever.
/// Over the cap, the oldest fold is dropped.
const MAX_ENTRIES: usize = 64;

/// One user+language's Level-2 projections, folded once and shared.
#[derive(Clone)]
pub struct Projections {
    /// Only set on the read-time copy; persisted event projections stay at
    /// zero.
    pub knowledge_revision: i64,
    pub deck: Deck,
    /// lemma → the accumulators every bucket is derived from. Carried
    /// alongside the deck because "known" has TWO roads — FSRS maturity and an
    /// explicit `marked_known`/mature import — and the deck only knows the
    /// first. See `gloss.rs`.
    ///
    /// The raw aggregates rather than a materialised bucket map, so a caller
    /// can classify just the lemmas it cares about (a subtitle line's ~10)
    /// instead of the whole vocabulary, and so they can be folded forward.
    pub aggs: HashMap<String, LemmaAgg>,
    /// Highest event `seq` folded in. The delta path asks the store for
    /// everything above it.
    pub folded_through_seq: i64,
    /// Events folded in so far. Cross-checked against the store's total to
    /// catch a row the `seq` scan could never see — see `StreamDelta`.
    pub folded_rows: i64,
    /// Latest `occurred_at_ms` folded in. The delta fold is only valid for
    /// events at or after this instant; anything earlier forces a rebuild.
    pub max_occurred_at_ms: i64,
    pub folded_at_ms: i64,
}

/// Per-app-instance, NOT a process global: it hangs off `AppState` so it is
/// scoped to the store it was folded from. A process-wide static would let one
/// instance serve another's decks — harmless in production (one store per
/// process) but a real correctness trap, and tests with independent stores
/// would silently read each other's history.
#[derive(Default)]
pub struct DeckCache {
    // Five-second cross-instance freshness bound; local writes invalidate at
    // once.
    revisions: Mutex<(u64, HashMap<String, (i64, std::time::Instant)>)>,
    // Accounts whose authoritative one-time import marker this instance has
    // observed. Eviction only causes one extra revision refresh, never
    // staleness.
    imported: Mutex<std::collections::HashSet<String>>,
    revision_locks:
        Mutex<HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>,
    pub(crate) vocabulary: Mutex<
        HashMap<String, (i64, Arc<HashMap<String, savi_core::vocab::Bucket>>)>,
    >,
    pub(crate) vocabulary_gate: tokio::sync::Mutex<()>,
    knowledge:
        Mutex<HashMap<(String, String), (Arc<Projections>, Arc<Projections>)>>,
    entries: Mutex<HashMap<(String, String), Arc<Projections>>>,
    /// Keys whose deck is known to be behind the log. Held SEPARATELY from the
    /// entries so an invalidation marks a deck stale without discarding it —
    /// the delta fold starts from that deck rather than replaying the history.
    dirty: Mutex<std::collections::HashSet<(String, String)>>,
    /// Folds performed, per `(user, lang)`. Diagnostics — and the only honest
    /// way for a test to assert that reads SHARE a fold rather than each doing
    /// one. Per-key rather than a single counter so tests running in parallel
    /// against different users don't perturb each other's measurement.
    builds: Mutex<HashMap<(String, String), u64>>,
    /// Of those, how many replayed the whole history. The delta path's whole
    /// purpose is to keep this flat while `builds` climbs.
    full_folds: Mutex<HashMap<(String, String), u64>>,
    /// One build lock per `(user, lang)` — the single-flight guard.
    ///
    /// The Words tab fires several requests at once (list, distribution,
    /// report), and every one of them missed the cache independently and ran
    /// its OWN full fold: two concurrent 209-second replays of the same 41,608
    /// events, observed in production logs. Worse, each then spawned a persist,
    /// and the two interleaved — A deletes, B deletes, A inserts, B inserts
    /// into A's rows — so `lemma_state` never populated:
    ///
    ///   duplicate key value violates unique constraint "lemma_state_pkey"
    ///
    /// This was visible as a race when the cache was written and dismissed as
    /// "harmless, last wins". It is not harmless when the work is minutes long
    /// and has a side effect.
    builders: Mutex<HashMap<(String, String), Arc<tokio::sync::Mutex<()>>>>,
}

impl DeckCache {
    pub fn observe_imported(&self, user: &str) {
        let mut imported = self.imported.lock().unwrap();
        if imported.contains(user) {
            return;
        }
        // Hold the marker lock until invalidation is complete: another reader
        // must not observe the marker while a pre-import revision remains
        // cached.
        self.invalidate_knowledge(user);
        if imported.len() >= MAX_ENTRIES {
            if let Some(oldest) = imported.iter().next().cloned() {
                imported.remove(&oldest);
            }
        }
        imported.insert(user.into());
    }
    pub fn revision_lock(&self, user: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.revision_locks.lock().unwrap();
        if let Some(lock) = locks.get(user).and_then(std::sync::Weak::upgrade) {
            return lock;
        }
        locks.retain(|_, lock| lock.strong_count() > 0);
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        // Overflow may duplicate a cold read, but never blocks another account
        // behind a slow query or grows this metadata map without a bound.
        if locks.len() < MAX_ENTRIES {
            locks.insert(user.into(), Arc::downgrade(&lock));
        }
        lock
    }
    pub fn knowledge_revision(&self, user: &str) -> Option<i64> {
        let cache = self.revisions.lock().ok()?;
        let (revision, checked) = cache.1.get(user)?;
        (checked.elapsed() < std::time::Duration::from_secs(5))
            .then_some(*revision)
    }
    pub fn revision_generation(&self) -> u64 {
        self.revisions.lock().unwrap().0
    }
    pub fn cache_revision(&self, user: &str, revision: i64, generation: u64) {
        let mut cache = self.revisions.lock().unwrap();
        // A read started before a local write must not repopulate its old
        // revision.
        if cache.0 != generation {
            return;
        }
        if cache.1.len() >= MAX_ENTRIES {
            if let Some(key) = cache
                .1
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(key, _)| key.clone())
            {
                cache.1.remove(&key);
            }
        }
        cache
            .1
            .insert(user.into(), (revision, std::time::Instant::now()));
    }
    pub fn invalidate_knowledge(&self, user: &str) {
        let mut cache = self.revisions.lock().unwrap();
        cache.0 = cache.0.wrapping_add(1);
        cache.1.remove(user);
    }
    #[cfg(test)]
    pub fn expire_knowledge_revision(&self, user: &str) {
        if let Some((_, checked)) =
            self.revisions.lock().unwrap().1.get_mut(user)
        {
            *checked =
                std::time::Instant::now() - std::time::Duration::from_secs(6);
        }
    }

    pub fn knowledge_get(
        &self,
        user: &str,
        lang: &str,
        base: &Arc<Projections>,
        revision: i64,
    ) -> Option<Arc<Projections>> {
        let guard = self.knowledge.lock().ok()?;
        let (original, overlay) = guard.get(&(user.into(), lang.into()))?;
        (Arc::ptr_eq(original, base) && overlay.knowledge_revision == revision)
            .then(|| overlay.clone())
    }

    pub fn knowledge_put(
        &self,
        user: &str,
        lang: &str,
        base: Arc<Projections>,
        overlay: Arc<Projections>,
    ) {
        if let Ok(mut guard) = self.knowledge.lock() {
            if guard.len() >= MAX_ENTRIES {
                if let Some(key) = guard.keys().next().cloned() {
                    guard.remove(&key);
                }
            }
            guard.insert((user.into(), lang.into()), (base, overlay));
        }
    }
    /// The cached projections for `(user, lang)`, if still fresh.
    pub fn get(
        &self,
        user: &str,
        lang: &str,
        now_ms: i64,
    ) -> Option<Arc<Projections>> {
        let key = (user.to_string(), lang.to_string());
        if self.dirty.lock().ok()?.contains(&key) {
            return None; // a write landed — the delta path must run
        }
        let guard = self.entries.lock().ok()?;
        let hit = guard.get(&key)?;
        (now_ms - hit.folded_at_ms < TTL_MS).then(|| hit.clone())
    }

    /// The cached projections REGARDLESS of freshness — the starting point for
    /// a delta fold, which brings a stale deck up to date instead of throwing
    /// away work already done.
    pub fn get_stale(
        &self,
        user: &str,
        lang: &str,
    ) -> Option<Arc<Projections>> {
        let guard = self.entries.lock().ok()?;
        guard.get(&(user.to_string(), lang.to_string())).cloned()
    }

    /// Publish a folded projection. Counts as a build.
    #[allow(clippy::too_many_arguments)]
    pub fn put(
        &self,
        user: &str,
        lang: &str,
        deck: Deck,
        aggs: HashMap<String, LemmaAgg>,
        folded_through_seq: i64,
        folded_rows: i64,
        max_occurred_at_ms: i64,
        now_ms: i64,
    ) -> Arc<Projections> {
        let key = (user.to_string(), lang.to_string());
        let projections = Arc::new(Projections {
            knowledge_revision: 0,
            deck,
            aggs,
            folded_through_seq,
            folded_rows,
            max_occurred_at_ms,
            folded_at_ms: now_ms,
        });
        if let Ok(mut counts) = self.builds.lock() {
            *counts.entry(key.clone()).or_insert(0) += 1;
        }
        if let Ok(mut guard) = self.entries.lock() {
            if guard.len() >= MAX_ENTRIES {
                // Drop the oldest fold rather than growing without bound.
                if let Some(oldest) = guard
                    .iter()
                    .min_by_key(|(_, p)| p.folded_at_ms)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&oldest);
                }
            }
            guard.insert(key.clone(), projections.clone());
        }
        if let Ok(mut dirty) = self.dirty.lock() {
            dirty.remove(&key);
        }
        projections
    }

    /// Drop every language's projection for one user — call after an ingest
    /// that ACTUALLY stored rows.
    ///
    /// Per-user rather than per-language because a batch may span languages
    /// and the store's response counts rows, not languages. Dropping a
    /// projection is cheap (re-folded on demand); serving a stale one is not.
    pub fn invalidate_user(&self, user: &str) {
        let keys: Vec<(String, String)> = match self.entries.lock() {
            Ok(guard) => {
                guard.keys().filter(|(u, _)| u == user).cloned().collect()
            }
            Err(_) => return,
        };
        if let Ok(mut dirty) = self.dirty.lock() {
            dirty.extend(keys);
        }
    }

    /// Mark a key stale without discarding its deck. Used after restoring a
    /// projection from disk: the rows were folded at some past watermark, so
    /// the delta path must run to catch up on anything since.
    pub fn mark_dirty(&self, user: &str, lang: &str) {
        if let Ok(mut dirty) = self.dirty.lock() {
            dirty.insert((user.to_string(), lang.to_string()));
        }
    }

    /// Record that a fold replayed the WHOLE history rather than a delta —
    /// either a cold miss or a guard rejecting the delta.
    pub fn note_full_fold(&self, user: &str, lang: &str) {
        if let Ok(mut counts) = self.full_folds.lock() {
            *counts
                .entry((user.to_string(), lang.to_string()))
                .or_insert(0) += 1;
        }
    }

    /// Whole-history replays for `(user, lang)`. The delta path is only doing
    /// its job if this stays flat while `builds` climbs.
    pub fn full_folds(&self, user: &str, lang: &str) -> u64 {
        self.full_folds
            .lock()
            .ok()
            .and_then(|c| c.get(&(user.to_string(), lang.to_string())).copied())
            .unwrap_or(0)
    }

    /// The build lock for `(user, lang)`, created on first use. Callers await
    /// it and then RE-CHECK the cache: whoever loses the race finds the
    /// winner's fold already published and does no work at all.
    pub fn builder_lock(
        &self,
        user: &str,
        lang: &str,
    ) -> Arc<tokio::sync::Mutex<()>> {
        let key = (user.to_string(), lang.to_string());
        let mut guard = match self.builders.lock() {
            Ok(g) => g,
            // Poisoned only if a builder panicked; an unshared lock still
            // yields correct (if unserialised) behaviour.
            Err(_) => return Arc::new(tokio::sync::Mutex::new(())),
        };
        guard
            .entry(key)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    /// Folds performed for `(user, lang)` since this instance started.
    pub fn builds(&self, user: &str, lang: &str) -> u64 {
        self.builds
            .lock()
            .ok()
            .and_then(|c| c.get(&(user.to_string(), lang.to_string())).copied())
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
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
}

#[cfg(test)]
mod knowledge_revision_tests {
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
}
