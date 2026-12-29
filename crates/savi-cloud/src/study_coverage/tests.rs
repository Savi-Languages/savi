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
    let key =
        |u: usize, t: usize| (u.to_string(), "ja".to_owned(), t.to_string());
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
    for failure in [&store.fail_next_anki_read, &store.fail_next_settings_read]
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
