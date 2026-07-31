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
//! ## Why a full re-fold rather than an incremental one
//!
//! SV-26 sketches folding only the events after a stored `seq`. That is not
//! sound as stated: `Deck::fold` sorts the whole timeline by `occurred_at_ms`
//! and replays it in order, so folding a new batch onto an existing deck only
//! matches a full fold when arrivals are monotonic in EVENT time — and they
//! are not. An Anki seed import writes historical events, and a device that
//! was offline pushes a backdated batch. Incremental folding therefore needs
//! out-of-order detection plus a rebuild trigger to stay equal to a full fold,
//! which is the property the whole cache has to preserve.
//!
//! (A `seq` watermark has a second hole: `nextval` is assigned at INSERT time,
//! but a transaction holding a LOWER seq can commit AFTER a higher one, so a
//! "fold everything above the watermark" scan would skip it permanently.)
//!
//! Invalidate-and-re-fold has neither problem, and the write cadence makes it
//! cheap: extension encounters reach the cloud in batched outbox drains (~30 s
//! while watching), not per line. So a fold happens a handful of times an
//! episode instead of ~900 times.
//!
//! The durable `deck_state` table stays the follow-up; it plugs in behind this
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
use savi_core::vocab::Bucket;

/// How long a projection may be served after it was folded. Only defends
/// against a sibling Cloud Run instance's writes — local writes invalidate.
const TTL_MS: i64 = 60_000;

/// Bound on distinct (user, lang) projections held. Two dogfooders today, but
/// an unbounded map keyed by user id is how a service leaks memory forever.
/// Over the cap, the oldest fold is dropped.
const MAX_ENTRIES: usize = 64;

/// One user+language's Level-2 projections, folded once and shared.
pub struct Projections {
    pub deck: Deck,
    /// lemma → bucket. Carried alongside the deck because "known" has TWO
    /// roads — FSRS maturity and an explicit `marked_known`/mature import —
    /// and the deck only knows the first. See `gloss.rs`.
    pub buckets: HashMap<String, Bucket>,
    folded_at_ms: i64,
}

/// Per-app-instance, NOT a process global: it hangs off `AppState` so it is
/// scoped to the store it was folded from. A process-wide static would let one
/// instance serve another's decks — harmless in production (one store per
/// process) but a real correctness trap, and tests with independent stores
/// would silently read each other's history.
#[derive(Default)]
pub struct DeckCache {
    entries: Mutex<HashMap<(String, String), Arc<Projections>>>,
    /// Folds performed, per `(user, lang)`. Diagnostics — and the only honest
    /// way for a test to assert that reads SHARE a fold rather than each doing
    /// one. Per-key rather than a single counter so tests running in parallel
    /// against different users don't perturb each other's measurement.
    builds: Mutex<HashMap<(String, String), u64>>,
}

impl DeckCache {
    /// The cached projections for `(user, lang)`, if still fresh.
    pub fn get(&self, user: &str, lang: &str, now_ms: i64) -> Option<Arc<Projections>> {
        let guard = self.entries.lock().ok()?;
        let hit = guard.get(&(user.to_string(), lang.to_string()))?;
        (now_ms - hit.folded_at_ms < TTL_MS).then(|| hit.clone())
    }

    /// Publish a freshly folded projection. Counts as a build.
    pub fn put(
        &self,
        user: &str,
        lang: &str,
        deck: Deck,
        buckets: HashMap<String, Bucket>,
        now_ms: i64,
    ) -> Arc<Projections> {
        let key = (user.to_string(), lang.to_string());
        let projections = Arc::new(Projections { deck, buckets, folded_at_ms: now_ms });
        if let Ok(mut counts) = self.builds.lock() {
            *counts.entry(key.clone()).or_insert(0) += 1;
        }
        if let Ok(mut guard) = self.entries.lock() {
            if guard.len() >= MAX_ENTRIES {
                // Drop the oldest fold rather than growing without bound.
                if let Some(oldest) =
                    guard.iter().min_by_key(|(_, p)| p.folded_at_ms).map(|(k, _)| k.clone())
                {
                    guard.remove(&oldest);
                }
            }
            guard.insert(key, projections.clone());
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
        if let Ok(mut guard) = self.entries.lock() {
            guard.retain(|(u, _), _| u != user);
        }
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
        cache.put("u", "es", deck(), HashMap::new(), 1_000_000);

        assert!(cache.get("u", "es", 1_000_000 + TTL_MS - 1).is_some());
        assert!(
            cache.get("u", "es", 1_000_000 + TTL_MS).is_none(),
            "past the TTL the fold must be redone, so a sibling instance's writes land"
        );
    }

    #[test]
    fn invalidating_a_user_leaves_other_users_alone() {
        let cache = DeckCache::default();
        cache.put("u-a", "es", deck(), HashMap::new(), 1_000_000);
        cache.put("u-b", "es", deck(), HashMap::new(), 1_000_000);

        cache.invalidate_user("u-a");

        assert!(cache.get("u-a", "es", 1_000_000).is_none());
        assert!(cache.get("u-b", "es", 1_000_000).is_some(), "invalidation must not be global");
    }

    #[test]
    fn a_users_languages_are_separate_entries() {
        let cache = DeckCache::default();
        cache.put("u", "es", deck(), HashMap::new(), 1_000_000);
        cache.put("u", "ja", deck(), HashMap::new(), 1_000_000);

        assert!(cache.get("u", "es", 1_000_000).is_some());
        assert!(cache.get("u", "ja", 1_000_000).is_some());
    }

    /// The eviction bound must never grow past the cap, however many users.
    #[test]
    fn the_entry_count_stays_bounded() {
        let cache = DeckCache::default();
        for i in 0..(MAX_ENTRIES * 2) {
            cache.put(&format!("u{i}"), "es", deck(), HashMap::new(), 1_000_000 + i as i64);
        }
        assert!(cache.entries.lock().unwrap().len() <= MAX_ENTRIES);
    }
}
