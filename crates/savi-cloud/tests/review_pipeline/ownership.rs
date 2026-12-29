use super::fixtures::{enable, line};
use super::*;

#[tokio::test]
async fn each_background_job_uses_its_own_provider_before_service_fallback() {
    owner_contract(std::sync::Arc::new(InMemoryStore::default()), true).await;
}

#[tokio::test]
async fn sealed_owner_keys_work_without_a_service_key() {
    owner_contract(std::sync::Arc::new(InMemoryStore::default()), false).await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_review_owners_and_consent() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    let store = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    owner_contract(std::sync::Arc::new(store), true).await;
}

async fn owner_contract(store: std::sync::Arc<dyn Store>, service: bool) {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use savi_cloud::store::{ApiKeyRow, KeyCaps};
    use savi_cloud::{
        ai::{AiState, ChatProvider, FakeLlm},
        auth::Auth,
        AppState,
    };
    use std::sync::Arc;
    let key = Arc::new(
        savi_cloud::crypto::TokenKey::from_base64(&STANDARD.encode([34u8; 32]))
            .unwrap(),
    );
    let answer = serde_json::json!({
        "defer":false,
        "targets":[{
            "candidateId":0,
            "reason":"In context",
            "coveredBy":null,
            "familiarity":"likely_unfamiliar"
        }]
    })
    .to_string();
    let fake = Arc::new(
        FakeLlm::default().with_chat("review-analysis-openrouter", Ok(&answer)),
    );
    let state = Arc::new(AppState {
        store: store.clone(),
        auth: Auth::Dev,
        analyzers: Default::default(),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        drive: None,
        ai: Some(AiState::from_parts(
            if service {
                vec![ChatProvider::new("openrouter", false, "test")]
            } else {
                vec![]
            },
            vec![],
            fake.clone(),
        )),
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: Some(key.clone()),
    });

    let (code, health) =
        worker_health(axum::extract::State(state.clone())).await;
    assert_eq!(code, axum::http::StatusCode::OK);
    assert_eq!(health.0["status"], "idle");
    for owner in ["first", "second"] {
        enable(store.as_ref(), owner).await;
        let expected = format!("synthetic-{owner}");
        let sealed = savi_cloud::keys::seal_value(
            &key,
            owner,
            "openrouter",
            owner,
            &expected,
        );
        store
            .api_key_put(
                owner,
                ApiKeyRow {
                    id: owner.into(),
                    provider: "openrouter".into(),
                    key_value: sealed,
                    label: None,
                    exhausted_until_ms: 0,
                    created_at_ms: 1,
                    model: None,
                    sealed: true,
                },
                KeyCaps::NONE,
            )
            .await
            .unwrap();
        let item = line("食べました");
        let id = store
            .review_enqueue(Job::new(owner, item, true))
            .await
            .unwrap();
        assert_eq!(drain(state.clone()).await.unwrap(), 1);
        assert_eq!(fake.chat_specs().last().unwrap().1, expected);
        let job = store.review_job(owner, &id).await.unwrap().unwrap();
        let analysis = job.analysis.expect("persisted grounded result");
        assert_eq!(analysis.targets.len(), 1);
        assert!(!analysis.targets[0].point.id.is_empty());
    }
    assert_eq!(fake.chat_specs().len(), 2);

    // An earlier upload is not permission for another paid analysis after
    // the owner disabled transcript sync.
    store
        .review_enqueue(Job::new("first", line("食べない"), false))
        .await
        .unwrap();
    assert!(tick(state.clone()).await.unwrap());
    assert_eq!(fake.chat_specs().len(), 2);
    assert!(!tick(state.clone()).await.unwrap());
    store
        .put_setting(
            "first",
            "transcriptSync",
            serde_json::json!({
                "enabled": true
            }),
            2,
        )
        .await
        .unwrap();
    assert!(tick(state.clone()).await.unwrap());
    assert_eq!(fake.chat_specs().len(), 3);
    assert_eq!(fake.chat_specs()[2].1, "synthetic-first");
    let (code, health) =
        worker_health(axum::extract::State(state.clone())).await;
    assert_eq!(code, axum::http::StatusCode::OK);
    assert_eq!(health.0["status"], "healthy");

    // The queue can span several invocations. An empty one exits.
    for index in 1..=6 {
        let item = line(&"…".repeat(index));
        store
            .review_enqueue(Job::new("first", item, false))
            .await
            .unwrap();
    }
    let initial = drain(state.clone()).await.unwrap();
    assert!((1..=3).contains(&initial));
    let mut count = initial;
    for _ in 0..6 {
        let claimed = drain(state.clone()).await.unwrap();
        count += claimed;
        if claimed == 0 {
            break;
        }
    }
    assert_eq!(count, 6);
    assert_eq!(drain(state).await.unwrap(), 0);
    assert_eq!(fake.chat_specs().len(), 3);
}
