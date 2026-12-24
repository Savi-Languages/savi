//! Small knowledge overlays for a client-owned transcript. Cache identities are
//! account scoped; no transcript, AI call, database table or polling scheduler.
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    reading_knowledge::ReadingKnowledge,
    AppState,
};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverageBody {
    lang: String,
    terms: Option<Vec<Term>>,
    terms_key: Option<String>,
    previous: Option<String>,
    #[serde(default)]
    fresh: bool,
}
#[derive(Deserialize, Serialize)]
struct Term {
    lemma: String,
    surface: String,
    reportable: bool,
}
#[derive(Serialize)]
struct Label {
    bucket: Option<savi_core::vocab::Bucket>,
    status: Option<&'static str>,
}
struct Entry {
    terms: Arc<Vec<Term>>,
    labels: Vec<Label>,
    revision: String,
    projection: (i64, i64, i64, i64),
    evidence: String,
    evidence_current: bool,
    created: Instant,
    bytes: usize,
}
struct Cached {
    entry: Arc<Entry>,
    touched: Instant,
}
#[derive(Default)]
pub struct CoverageCache {
    entries: Mutex<HashMap<(String, String, String), Cached>>,
    #[cfg(test)]
    builds: std::sync::atomic::AtomicU64,
}
impl CoverageCache {
    fn get(&self, key: &(String, String, String)) -> Option<Arc<Entry>> {
        let mut entries = self.entries.lock().ok()?;
        let cached = entries.get_mut(key)?;
        if cached.touched.elapsed() >= Duration::from_secs(1800)
            || cached.entry.created.elapsed() >= Duration::from_secs(43200)
        {
            return None;
        }
        cached.touched = Instant::now();
        Some(cached.entry.clone())
    }
    fn put(&self, key: (String, String, String), entry: Arc<Entry>) {
        let Ok(mut entries) = self.entries.lock() else {
            return;
        };
        entries.retain(|_, e| {
            e.touched.elapsed() < Duration::from_secs(1800)
                && e.entry.created.elapsed() < Duration::from_secs(43200)
        });
        // A slow compact rebuild must not undo a more recent full resend.
        if entry.bytes > 2 * 1024 * 1024
            || entry.created.elapsed() >= Duration::from_secs(43_200)
            || entries
                .get(&key)
                .is_some_and(|old| old.entry.created > entry.created)
        {
            return;
        }
        entries.remove(&key);
        while entries.keys().filter(|k| k.0 == key.0).count() >= 4
            || entries
                .iter()
                .filter(|(k, _)| k.0 == key.0)
                .map(|(_, e)| e.entry.bytes)
                .sum::<usize>()
                + entry.bytes
                > 2 * 1024 * 1024
        {
            let oldest = entries
                .iter()
                .filter(|(k, _)| k.0 == key.0)
                .min_by_key(|(_, e)| e.touched)
                .map(|(k, _)| k.clone())
                .unwrap();
            entries.remove(&oldest);
        }
        while entries.len() >= 32
            || entries.values().map(|e| e.entry.bytes).sum::<usize>()
                + entry.bytes
                > 8 * 1024 * 1024
        {
            let Some(oldest) = entries
                .iter()
                .min_by_key(|(_, e)| e.touched)
                .map(|(k, _)| k.clone())
            else {
                return;
            };
            entries.remove(&oldest);
        }
        entries.insert(
            key,
            Cached {
                entry,
                touched: Instant::now(),
            },
        );
    }
}
fn reply(
    entry: &Entry,
    terms_key: &str,
    previous: Option<&str>,
) -> Json<Value> {
    Json(if previous == Some(entry.revision.as_str()) {
        json!({"revision":entry.revision,"termsKey":terms_key})
    } else {
        json!({
            "revision":entry.revision,
            "termsKey":terms_key,
            "labels":entry.labels
        })
    })
}
pub async fn coverage(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<CoverageBody>,
) -> ApiResult<Json<Value>> {
    coverage_at(s, user, body, savi_core::event::now_ms).await
}
async fn coverage_at(
    s: Arc<AppState>,
    user: String,
    mut body: CoverageBody,
    now: impl FnOnce() -> i64,
) -> ApiResult<Json<Value>> {
    if body.lang.len() > 32
        || body.previous.as_ref().is_some_and(|v| v.len() > 128)
        || body.terms_key.as_ref().is_some_and(|v| {
            v.len() != 64 || !v.bytes().all(|b| b.is_ascii_hexdigit())
        })
    {
        return Err(ApiError::bad_request("Invalid coverage identity"));
    }
    body.lang = crate::routes::base_lang(&body.lang);
    if s.analyzers.get(&body.lang).is_none() {
        return Err(ApiError::bad_request("Unsupported language"));
    }
    let (terms_key, supplied) = if let Some(terms) = body.terms {
        if terms.len() > 10_000
            || terms.iter().any(|t| {
                t.lemma.is_empty()
                    || t.lemma.len() > 1000
                    || t.surface.len() > 1000
            })
            || terms
                .iter()
                .map(|t| t.lemma.len() + t.surface.len())
                .sum::<usize>()
                > 500_000
        {
            return Err(ApiError::bad_request(
                "Coverage request exceeds limits",
            ));
        }
        let key = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(&body.lang, &terms)).unwrap())
        );
        if body.terms_key.as_ref().is_some_and(|v| *v != key) {
            return Err(ApiError::bad_request("termsKey does not match terms"));
        }
        (key, Some(Arc::new(terms)))
    } else {
        (
            body.terms_key.ok_or_else(|| {
                ApiError::bad_request("Supply terms or termsKey")
            })?,
            None,
        )
    };
    let key = (user.clone(), body.lang.clone(), terms_key.clone());
    let cached = s.coverage_cache.get(&key);
    // Refresh source identities first. Local writes invalidate and sibling
    // writes are bounded by the existing projection/evidence cache TTLs.
    if body.fresh {
        // Wait out any pre-edit fold. Its publication clears dirty flags.
        // Release the lock before projections runs its own single-flight.
        let lock = s.deck_cache.builder_lock(&user, &body.lang);
        let _building = lock.lock().await;
        s.deck_cache.mark_dirty(&user, &body.lang);
        s.deck_cache.invalidate_knowledge(&user);
        s.reading_evidence_cache.invalidate_user(&user);
    }
    let (terms, created) = match supplied
        .map(|terms| (terms, Instant::now()))
        .or_else(|| cached.as_ref().map(|e| (e.terms.clone(), e.created)))
    {
        Some(pair) => pair,
        None => {
            return Ok(Json(json!({"termsRequired":true,"termsKey":terms_key})))
        }
    };
    let evidence = ReadingKnowledge::evidence(&s, &user, &body.lang).await?;
    let projection = crate::routes::projections(&s, &user, &body.lang).await?;
    // Use one instant for both the cache identity and the labels.
    let current = evidence.current_at(&body.lang, now());
    let projection_id = (
        projection.folded_through_seq,
        projection.folded_rows,
        projection.max_occurred_at_ms,
        projection.knowledge_revision,
    );
    if let Some(entry) = cached.filter(|e| {
        e.projection == projection_id
            && e.evidence == evidence.revision
            && e.evidence_current == current
    }) {
        return Ok(reply(&entry, &terms_key, body.previous.as_deref()));
    }
    #[cfg(test)]
    s.coverage_cache
        .builds
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let knowledge =
        ReadingKnowledge::from_evidence(projection.clone(), &evidence, current);
    let labels: Vec<Label> = terms
        .iter()
        .map(|t| Label {
            bucket: if t.reportable {
                projection.aggs.get(&t.lemma).and_then(|a| a.bucket())
            } else {
                None
            },
            status: knowledge.status(&t.lemma, &t.surface, t.reportable),
        })
        .collect();
    let revision = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(&terms_key, &labels)).unwrap())
    );
    // Compact typed labels avoid per-token JSON object/tree allocations.
    // Account and global budgets include capacities plus conservative overhead.
    let bytes = terms
        .iter()
        .map(|t| t.lemma.capacity() + t.surface.capacity() + 32)
        .sum::<usize>()
        + terms.capacity() * std::mem::size_of::<Term>()
        + labels.capacity() * std::mem::size_of::<Label>()
        + 2048;
    let entry = Arc::new(Entry {
        terms,
        labels,
        revision,
        projection: projection_id,
        evidence: evidence.revision.clone(),
        evidence_current: current,
        created,
        bytes,
    });
    s.coverage_cache.put(key, entry.clone());
    Ok(reply(&entry, &terms_key, body.previous.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delayed_compact_writes_cannot_expire_a_full_resend() {
        let cache = CoverageCache::default();
        let key = ("owner".to_owned(), "ja".to_owned(), "id".to_owned());
        let make = |created| {
            Arc::new(Entry {
                terms: Arc::new(vec![]),
                labels: vec![],
                revision: "r".into(),
                projection: (0, 0, 0, 0),
                evidence: "e".into(),
                evidence_current: false,
                created,
                bytes: 128,
            })
        };
        let now = Instant::now();
        let resend = make(now);
        cache.put(key.clone(), resend.clone());
        for age in [1, 43_201] {
            cache.put(key.clone(), make(now - Duration::from_secs(age)));
            assert!(Arc::ptr_eq(&cache.get(&key).unwrap(), &resend));
        }
    }

    #[test]
    fn cache_is_bounded_by_account_count_and_bytes() {
        let cache = CoverageCache::default();
        let make = |bytes| {
            Arc::new(Entry {
                terms: Arc::new(vec![]),
                labels: vec![],
                revision: "r".into(),
                projection: (0, 0, 0, 0),
                evidence: "e".into(),
                evidence_current: false,
                created: Instant::now(),
                bytes,
            })
        };
        for user in 0..40 {
            for term in 0..6 {
                cache.put(
                    (user.to_string(), "ja".into(), term.to_string()),
                    make(1024),
                );
            }
        }
        let entries = cache.entries.lock().unwrap();
        assert_eq!(entries.len(), 32);
        assert!(entries.keys().filter(|k| k.0 == "39").count() <= 4);
        drop(entries);

        let cache = CoverageCache::default();
        let mib = 1024 * 1024;
        let key = |u: usize, t: usize| {
            (u.to_string(), "ja".to_owned(), t.to_string())
        };
        cache.put(key(0, 0), make(mib));
        cache.put(key(0, 1), make(mib));
        assert_eq!(cache.entries.lock().unwrap().len(), 2);
        cache.put(key(0, 2), make(mib));
        assert_eq!(cache.entries.lock().unwrap().len(), 2);
        for user in 1..=4 {
            cache.put(key(user, 0), make(2 * mib));
        }
        let entries = cache.entries.lock().unwrap();
        assert!(entries.len() < 6);
        assert_eq!(
            entries.values().map(|e| e.entry.bytes).sum::<usize>(),
            8 * mib
        );
    }
    use crate::{
        auth::Auth,
        store::{InMemoryStore, Store},
    };
    fn setup() -> (Arc<AppState>, Arc<InMemoryStore>) {
        let store = Arc::new(InMemoryStore::default());
        let state = Arc::new(AppState {
            store: store.clone(),
            deck_cache: Default::default(),
            reading_evidence_cache: Default::default(),
            coverage_cache: Default::default(),
            distribution_cache: Default::default(),
            target_locks: Default::default(),
            analyzers: Default::default(),
            auth: Auth::Dev,
            drive: None,
            ai: None,
            posters: None,
            media: None,
            subs: Arc::new(crate::opensubs::UreqOpenSubtitles),
            objects: None,
            stt: None,
            seal_key: None,
        });
        (state, store)
    }
    async fn add_snapshot(store: &InMemoryStore, at: i64) {
        let raw = json!({
            "lang":"ja","observedAtMs":at,
            "entries":[{"text":"食べる","method":"anki","intervalDays":30,
            "suspended":false,"reviewed":true}]
        });
        store
            .watch_context_put("a", "anki:ja", &raw.to_string())
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn compact_rechecks_activation_and_expiry_with_a_previous_revision() {
        let (state, store) = setup();
        add_snapshot(&store, 10).await;
        let mut request = json!({"lang":"ja","terms":[
            {"lemma":"食べる","surface":"食べる","reportable":true}
        ]});
        for (at, status) in [
            (9_i64, "no_evidence"),
            (10, "known"),
            (10 + 30 * 86_400_000_i64 + 1, "no_evidence"),
        ] {
            let body = serde_json::from_value(request).unwrap();
            let response = coverage_at(state.clone(), "a".into(), body, || at)
                .await
                .unwrap()
                .0;
            assert_eq!(response["labels"][0]["status"], status);
            request = json!({
                "lang":"ja","termsKey":response["termsKey"],
                "previous":response["revision"]
            });
        }
    }

    #[tokio::test]
    async fn optional_read_errors_do_not_block_annotation_or_get_cached() {
        use std::sync::atomic::Ordering;
        let (state, store) = setup();
        add_snapshot(&store, savi_core::event::now_ms()).await;
        let episode = || {
            crate::study::episode(
                State(state.clone()),
                AuthUser("a".into()),
                Json(
                    serde_json::from_value(json!({
                        "lang":"ja","episodeId":"ep",
                        "lines":[{"index":0,"text":"食べる。"}]
                    }))
                    .unwrap(),
                ),
            )
        };
        for failure in
            [&store.fail_next_anki_read, &store.fail_next_settings_read]
        {
            failure.store(true, Ordering::Relaxed);
            let response = episode().await.unwrap().0;
            assert!(!failure.load(Ordering::Relaxed));
            assert!(response.get("synthesis").is_some());
            let tokens = response["annotated"]["lines"][0]["tokens"]
                .as_array()
                .unwrap();
            assert!(tokens.iter().any(|t| t["status"] == "no_evidence"));
        }
        let recovered = episode().await.unwrap().0;
        let tokens = recovered["annotated"]["lines"][0]["tokens"]
            .as_array()
            .unwrap();
        assert!(tokens.iter().any(|t| t["status"] == "known"));
    }

    #[tokio::test]
    async fn unchanged_source_skips_label_build_even_after_cache_reload() {
        let (state, store) = setup();
        let body = |v| Json(serde_json::from_value::<CoverageBody>(v).unwrap());
        let first = coverage(
            State(state.clone()),
            AuthUser("a".into()),
            body(json!({"lang":"ja",
            "terms":[{"lemma":"食べる",
            "surface":"食べない",
        "reportable":true}]})),
        )
        .await
        .unwrap()
        .0;
        let compact = json!({
            "lang":"ja",
            "termsKey":first["termsKey"],
            "previous":first["revision"]
        });
        // Same content, different source allocations after revalidation.
        state.deck_cache.invalidate_user("a");
        state.reading_evidence_cache.invalidate_user("a");
        let unchanged = coverage(
            State(state.clone()),
            AuthUser("a".into()),
            body(compact.clone()),
        )
        .await
        .unwrap()
        .0;
        assert!(unchanged.get("labels").is_none());
        assert_eq!(
            state
                .coverage_cache
                .builds
                .load(std::sync::atomic::Ordering::Relaxed),
            1
        );
        // Simulate another instance writing: no local invalidation occurs.
        store
            .put_setting(
                "a",
                "saviRecordedHistoryComplete",
                json!(true),
                savi_core::event::now_ms(),
            )
            .await
            .unwrap();
        // A compact rebuild must preserve the original absolute deadline.
        let key = (
            "a".into(),
            "ja".into(),
            first["termsKey"].as_str().unwrap().to_owned(),
        );
        let original = state.coverage_cache.get(&key).unwrap().created;
        let mut fresh = compact;
        fresh["fresh"] = json!(true);
        let changed =
            coverage(State(state.clone()), AuthUser("a".into()), body(fresh))
                .await
                .unwrap()
                .0;
        assert_eq!(state.coverage_cache.get(&key).unwrap().created, original);
        assert_eq!(changed["labels"][0]["status"], "new_to_baseline");
        assert_eq!(
            state
                .coverage_cache
                .builds
                .load(std::sync::atomic::Ordering::Relaxed),
            2
        );

        // Simulate a pre-edit builder publishing after a fresh cache miss
        // starts. The resend must still find the old projection dirty.
        let lock = state.deck_cache.builder_lock("a", "ja");
        let guard = lock.lock().await;
        let miss = coverage(
            State(state.clone()),
            AuthUser("a".into()),
            body(json!({"lang":"ja","termsKey":"0".repeat(64),"fresh":true})),
        );
        let publish = async {
            state.deck_cache.put(
                "a",
                "ja",
                Default::default(),
                HashMap::new(),
                0,
                0,
                0,
                savi_core::event::now_ms(),
            );
            drop(guard);
        };
        let (response, ()) = tokio::join!(biased; miss, publish);
        assert_eq!(response.unwrap().0["termsRequired"], true);
        assert!(state
            .deck_cache
            .get("a", "ja", savi_core::event::now_ms())
            .is_none());
    }
}
