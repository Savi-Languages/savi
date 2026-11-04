//! Bounded per-instance evidence cache. Entries expire after five minutes;
//! local knowledge/settings writes invalidate them. No learner data is logged.
use crate::{error::ApiResult, watch_selection::KnowledgeSnapshot};
use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
pub struct Evidence {
    pub snapshot: Option<(String, i64)>,
    pub baseline: &'static str,
    pub revision: String,
    pub anki: Arc<HashMap<String, bool>>,
}
impl Evidence {
    pub fn new(
        snapshot: Option<KnowledgeSnapshot>,
        baseline: &'static str,
    ) -> Self {
        use sha2::{Digest, Sha256};
        let revision = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&(&snapshot, baseline))
                    .expect("evidence serializes")
            )
        );
        let mut anki = HashMap::new();
        if let Some(snapshot) = &snapshot {
            for e in &snapshot.entries {
                let known = e.reviewed
                    && !e.suspended
                    && e.interval_days
                        >= savi_core::vocab::MATURE_INTERVAL_DAYS;
                anki.entry(e.text.clone())
                    .and_modify(|v| *v |= known)
                    .or_insert(known);
            }
        }
        Self {
            snapshot: snapshot.map(|s| (s.lang, s.observed_at_ms)),
            baseline,
            revision,
            anki: Arc::new(anki),
        }
    }
}
struct Entry {
    value: Arc<Evidence>,
    loaded: Instant,
    user: String,
    bytes: usize,
}
const MAX_BYTES: usize = 16 * 1024 * 1024;
pub struct ReadingEvidenceCache {
    entries: Mutex<HashMap<String, Entry>>,
    gates: [tokio::sync::Mutex<()>; 16],
    generation: AtomicU64,
}
impl Default for ReadingEvidenceCache {
    fn default() -> Self {
        Self {
            entries: Default::default(),
            gates: std::array::from_fn(|_| tokio::sync::Mutex::new(())),
            generation: AtomicU64::new(0),
        }
    }
}
impl ReadingEvidenceCache {
    pub fn invalidate_user(&self, user: &str) {
        if let Ok(mut entries) = self.entries.lock() {
            self.generation.fetch_add(1, Ordering::SeqCst);
            entries.retain(|_, e| e.user != user);
        }
    }
    fn get(&self, key: &str) -> Option<Arc<Evidence>> {
        self.entries
            .lock()
            .ok()?
            .get(key)
            .filter(|e| e.loaded.elapsed() < Duration::from_secs(300))
            .map(|e| e.value.clone())
    }
    pub async fn load<F, Fut>(
        &self,
        user: &str,
        lang: &str,
        loader: F,
    ) -> ApiResult<Arc<Evidence>>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = ApiResult<Evidence>>,
    {
        let key =
            serde_json::to_string(&(user, lang)).expect("strings serialize");
        if let Some(value) = self.get(&key) {
            return Ok(value);
        }
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        key.hash(&mut hash);
        let _guard = self.gates[hash.finish() as usize % self.gates.len()]
            .lock()
            .await;
        let generation = self.generation.load(Ordering::SeqCst);
        if let Some(value) = self.get(&key) {
            return Ok(value);
        }
        let value = Arc::new(loader().await?);
        if let Ok(mut entries) = self.entries.lock() {
            let bytes = value.anki.keys().map(|k| k.capacity()).sum::<usize>()
                + value.anki.capacity() * 64
                + key.capacity()
                + user.len()
                + 1024;
            // A concurrent write must fence the stale load. Other users'
            // already cached entries remain reusable, unlike global-generation
            // eviction.
            if self.generation.load(Ordering::SeqCst) == generation
                && bytes <= MAX_BYTES
            {
                entries.remove(&key);
                while entries.len() >= 64
                    || entries.values().map(|e| e.bytes).sum::<usize>() + bytes
                        > MAX_BYTES
                {
                    if let Some(oldest) = entries
                        .iter()
                        .min_by_key(|(_, e)| e.loaded)
                        .map(|(k, _)| k.clone())
                    {
                        entries.remove(&oldest);
                    } else {
                        break;
                    }
                }
                entries.insert(
                    key,
                    Entry {
                        value: value.clone(),
                        loaded: Instant::now(),
                        user: user.into(),
                        bytes,
                    },
                );
            }
        }
        Ok(value)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn concurrent_reads_share_a_load_and_writes_invalidate() {
        let cache = ReadingEvidenceCache::default();
        let loads = AtomicU64::new(0);
        let read = || {
            cache.load("a", "ja", || async {
                loads.fetch_add(1, Ordering::SeqCst);
                tokio::task::yield_now().await;
                Ok(Evidence::new(None, "open_world"))
            })
        };
        let (a, b) = tokio::join!(read(), read());
        assert!(Arc::ptr_eq(&a.unwrap(), &b.unwrap()));
        assert_eq!(loads.load(Ordering::SeqCst), 1);
        cache.invalidate_user("a");
        read().await.unwrap();
        assert_eq!(loads.load(Ordering::SeqCst), 2);
        cache
            .load("b", "ja", || async {
                Ok(Evidence::new(None, "recorded_history_complete"))
            })
            .await
            .unwrap();
        assert_eq!(read().await.unwrap().baseline, "open_world");
        for e in cache.entries.lock().unwrap().values_mut() {
            e.loaded = Instant::now() - Duration::from_secs(301);
        }
        read().await.unwrap();
        assert_eq!(loads.load(Ordering::SeqCst), 3);
    }
    #[tokio::test]
    async fn invalidation_during_load_cannot_publish_a_reusable_stale_entry() {
        let cache = ReadingEvidenceCache::default();
        cache
            .load("a", "ja", || async {
                cache.invalidate_user("a");
                Ok(Evidence::new(None, "open_world"))
            })
            .await
            .unwrap();
        assert_eq!(
            cache
                .load("a", "ja", || async {
                    Ok(Evidence::new(None, "recorded_history_complete"))
                })
                .await
                .unwrap()
                .baseline,
            "recorded_history_complete"
        );
    }
    #[tokio::test]
    async fn invalidation_is_account_scoped_and_cache_has_a_byte_budget() {
        let cache = ReadingEvidenceCache::default();
        let b = cache
            .load("b", "ja", || async {
                Ok(Evidence::new(None, "open_world"))
            })
            .await
            .unwrap();
        cache.invalidate_user("a");
        let same = cache
            .load("b", "ja", || async {
                panic!("another account must stay cached")
            })
            .await
            .unwrap();
        assert!(Arc::ptr_eq(&b, &same));
        cache
            .load("huge", "ja", || async {
                let mut e = Evidence::new(None, "open_world");
                e.anki = Arc::new(HashMap::from([(
                    "x".repeat(MAX_BYTES + 1),
                    true,
                )]));
                Ok(e)
            })
            .await
            .unwrap();
        assert!(cache
            .entries
            .lock()
            .unwrap()
            .values()
            .all(|e| e.user != "huge"));
        assert!(
            cache
                .entries
                .lock()
                .unwrap()
                .values()
                .map(|e| e.bytes)
                .sum::<usize>()
                <= MAX_BYTES
        );
    }
}
