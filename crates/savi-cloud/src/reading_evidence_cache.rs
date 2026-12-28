//! Bounded per-instance evidence cache. Entries expire after five minutes;
//! local knowledge/settings writes invalidate them. No learner data is logged.
use crate::{
    error::{ApiError, ApiResult},
    watch_selection::KnowledgeSnapshot,
};
use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
pub struct Evidence {
    pub snapshot: Option<(String, i64)>,
    pub baseline: &'static str,
    pub revision: String,
    pub anki: Arc<HashMap<String, bool>>,
}
impl Evidence {
    pub(crate) fn current_at(&self, lang: &str, now: i64) -> bool {
        self.snapshot.as_ref().is_some_and(|(source, observed)| {
            source == lang
                && *observed <= now
                && now.saturating_sub(*observed) <= 30 * 86_400_000
        })
    }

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
    // One slot per gate. Cancellation leaves at most one account ID per
    // gate, overwritten by its next loader. Lock entries before loading
    // whenever both mutexes are needed.
    loading: Mutex<HashMap<usize, String>>,
}
impl Default for ReadingEvidenceCache {
    fn default() -> Self {
        Self {
            entries: Default::default(),
            gates: std::array::from_fn(|_| tokio::sync::Mutex::new(())),
            loading: Default::default(),
        }
    }
}
impl ReadingEvidenceCache {
    pub fn invalidate_user(&self, user: &str) {
        if let Ok(mut entries) = self.entries.lock() {
            self.loading
                .lock()
                .unwrap()
                .retain(|_, owner| owner.as_str() != user);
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
        F: Fn() -> Fut,
        Fut: std::future::Future<Output = ApiResult<Evidence>>,
    {
        let key =
            serde_json::to_string(&(user, lang)).expect("strings serialize");
        if let Some(value) = self.get(&key) {
            return Ok(value);
        }
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        key.hash(&mut hash);
        let slot = hash.finish() as usize % self.gates.len();
        let _guard = self.gates[slot].lock().await;
        if let Some(value) = self.get(&key) {
            return Ok(value);
        }
        // A write between snapshot and baseline reads can yield evidence
        // that never existed. Discard it for the caller as well as the
        // cache. Bound retries so a busy account cannot monopolize a gate.
        for _ in 0..3 {
            self.loading.lock().unwrap().insert(slot, user.to_owned());
            let result = loader().await;
            let mut entries = self.entries.lock().map_err(|_| {
                ApiError::internal("Evidence cache unavailable")
            })?;
            if self.loading.lock().unwrap().remove(&slot).is_none() {
                continue;
            }
            let value = Arc::new(result?);
            let bytes = value.anki.keys().map(|k| k.capacity()).sum::<usize>()
                + value.anki.capacity() * 64
                + key.capacity()
                + user.len()
                + 1024;
            if bytes <= MAX_BYTES {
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
            return Ok(value);
        }
        Err(ApiError::new(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "Evidence changed during read, retry",
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_activation_and_expiry_have_inclusive_boundaries() {
        let mut value = Evidence::new(None, "open_world");
        let expires = 10 + 30 * 86_400_000_i64;
        assert!(!value.current_at("ja", 10));
        value.snapshot = Some(("ja".into(), 10));
        assert!(!value.current_at("ja", 9));
        assert!(value.current_at("ja", 10));
        assert!(!value.current_at("es", 10));
        assert!(value.current_at("ja", expires));
        assert!(!value.current_at("ja", expires + 1));
        value.snapshot = Some(("ja".into(), i64::MIN));
        assert!(!value.current_at("ja", 10));
    }

    use std::sync::atomic::{AtomicU64, Ordering};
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
    async fn interrupted_read_retries_before_returning_mixed_evidence() {
        let cache = ReadingEvidenceCache::default();
        let reads = AtomicU64::new(0);
        let result = cache
            .load("a", "ja", || async {
                let first = reads.fetch_add(1, Ordering::SeqCst) == 0;
                let snapshot = (!first).then(|| KnowledgeSnapshot {
                    lang: "ja".into(),
                    observed_at_ms: savi_core::event::now_ms(),
                    entries: vec![crate::watch_selection::KnowledgeEntry {
                        text: "本".into(),
                        method: "test".into(),
                        interval_days: 30,
                        suspended: false,
                        reviewed: true,
                    }],
                });
                if first {
                    // Both writes follow the empty snapshot read.
                    cache.invalidate_user("a");
                    cache.invalidate_user("a");
                }
                cache.invalidate_user("b");
                Ok(Evidence::new(snapshot, "recorded_history_complete"))
            })
            .await
            .unwrap();
        assert_eq!(result.anki.get("本"), Some(&true));
        assert_eq!(reads.load(Ordering::SeqCst), 2);
        let hit = cache
            .load("a", "ja", || async {
                panic!("coherent retry should be cached")
            })
            .await
            .unwrap();
        assert!(Arc::ptr_eq(&result, &hit));
    }
    #[tokio::test]
    async fn continuous_changes_fail_closed_after_bounded_retries() {
        let cache = ReadingEvidenceCache::default();
        let calls = AtomicU64::new(0);
        let result = cache
            .load("a", "ja", || async {
                calls.fetch_add(1, Ordering::SeqCst);
                cache.invalidate_user("a");
                Ok(Evidence::new(None, "recorded_history_complete"))
            })
            .await;
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        let error = result.err().expect("expected interrupted reads to fail");
        assert_eq!(error.status, axum::http::StatusCode::SERVICE_UNAVAILABLE);
        assert!(cache.entries.lock().unwrap().is_empty());
        let recovered = cache
            .load("a", "ja", || async {
                Ok(Evidence::new(None, "open_world"))
            })
            .await
            .unwrap();
        assert_eq!(recovered.baseline, "open_world");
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
