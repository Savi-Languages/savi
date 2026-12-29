use super::fixtures::{analysis, enable, line};
use super::*;

#[tokio::test]
async fn prepare_then_hover_keeps_one_durable_job_and_promotes_interest() {
    let s = InMemoryStore::default();
    let j = Job::new("a", line("食べました"), false);
    s.review_enqueue(j.clone()).await.unwrap();
    let mut hover = j.clone();
    hover.interested = true;
    s.review_enqueue(hover).await.unwrap();
    let claimed = s.review_claim(100, 1000, false).await.unwrap().unwrap();
    assert!(claimed.interested);
    assert!(s.review_claim(101, 1000, false).await.unwrap().is_none());
    assert!(s.review_job("b", &j.id).await.unwrap().is_none());
    assert_eq!(
        s.review_claim(1101, 1000, false).await.unwrap().unwrap().id,
        j.id
    );
}

#[tokio::test]
async fn expired_worker_cannot_overwrite_new_worker_result() {
    let s = InMemoryStore::default();
    let j = Job::new("a", line("食べました"), true);
    s.review_enqueue(j).await.unwrap();
    let first = s.review_claim(100, 100, false).await.unwrap().unwrap();
    let second = s.review_claim(201, 100, false).await.unwrap().unwrap();
    assert!(!s
        .review_finish(&first, Some(Analysis::default()), None, 202)
        .await
        .unwrap());
    assert!(s
        .review_finish(&second, Some(Analysis::default()), None, 203)
        .await
        .unwrap());
}

#[tokio::test]
async fn hover_acknowledges_durable_job_before_any_ai_call() {
    use savi_cloud::{
        ai::{AiState, ChatProvider, FakeLlm},
        auth::Auth,
        AppState,
    };
    use std::sync::Arc;
    let store = Arc::new(InMemoryStore::default());
    enable(store.as_ref(), "a").await;
    let answer = serde_json::to_string(&analysis("食べました")).unwrap();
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
            vec![ChatProvider::new("openrouter", false, "test")],
            vec![],
            fake.clone(),
        )),
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    let response = savi_cloud::review_pipeline::interest(
        state.clone(),
        "a".into(),
        line("食べました"),
    )
    .await
    .unwrap()
    .0;
    assert_eq!(response["decision"], "pending");
    assert!(fake.chat_calls().is_empty());
    assert!(tick(state.clone()).await.unwrap());
    assert_eq!(fake.chat_calls().len(), 1);
    assert_eq!(store.watch_review_list("a").await.unwrap().len(), 1);
    let response = savi_cloud::review_pipeline::interest(
        state,
        "a".into(),
        line("食べました"),
    )
    .await
    .unwrap()
    .0;
    assert_eq!(response["decision"], "saved");
    assert_eq!(fake.chat_calls().len(), 1, "cache hit must not call AI");
}

#[tokio::test]
async fn retries_are_bounded_private_and_explicitly_recoverable() {
    let s = InMemoryStore::default();
    let j = Job::new("a", line("食べました"), true);
    s.review_enqueue(j.clone()).await.unwrap();
    for attempt in 0..5 {
        let now = attempt * 2_000_000;
        let claim = s.review_claim(now, 1000, false).await.unwrap().unwrap();
        s.review_finish(
            &claim,
            None,
            Some("provider_unavailable".into()),
            now + 1,
        )
        .await
        .unwrap();
    }
    assert_eq!(
        s.review_job("a", &j.id).await.unwrap().unwrap().status,
        "failed"
    );
    assert!(s
        .review_claim(20_000_000, 1000, false)
        .await
        .unwrap()
        .is_none());
    assert!(!s.review_retry("b", &j.id).await.unwrap());
    assert!(s.review_retry("a", &j.id).await.unwrap());
    let next = s
        .review_claim(20_000_000, 1000, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(next.attempts, 1);
    assert!(next.error.is_none());
}

#[tokio::test]
async fn prewarming_cannot_crowd_out_a_new_deliberate_hover() {
    let s = InMemoryStore::default();
    let template = Job::new("a", line("食べました"), false);
    for n in 0..10_000 {
        let mut j = template.clone();
        j.id = format!("prewarm:{n}");
        s.review_enqueue(j).await.unwrap();
    }
    let hover = Job::new("a", line("食べ物"), true);
    s.review_enqueue(hover.clone()).await.unwrap();
    assert_eq!(
        s.review_claim(100, 1000, false).await.unwrap().unwrap().id,
        hover.id
    );
    let mut extra = template;
    extra.id = "extra-prewarm".into();
    assert!(
        s.review_enqueue(extra).await.is_err(),
        "speculative work remains bounded"
    );
}

#[tokio::test]
async fn progress_covers_more_than_the_recent_hundred_jobs() {
    let s = InMemoryStore::default();
    for n in 0..120 {
        let mut v = serde_json::to_value(line("食べる")).unwrap();
        v["lineStartMs"] = (n * 1000).into();
        v["lineEndMs"] = (n * 1000 + 500).into();
        s.review_enqueue(Job::new(
            "progress",
            serde_json::from_value(v).unwrap(),
            false,
        ))
        .await
        .unwrap();
    }
    assert_eq!(s.review_recent("progress").await.unwrap().len(), 100);
    assert_eq!(
        s.review_progress("progress").await.unwrap()[0]["count"],
        120
    );
    assert!(s.review_progress("other").await.unwrap().is_empty());
}

#[tokio::test]
async fn background_capacity_reserves_one_global_slot_for_hover() {
    let s = InMemoryStore::default();
    for n in 0..5 {
        let cue = line("食べました");
        s.review_enqueue(Job::new(&format!("user-{n}"), cue, false))
            .await
            .unwrap();
    }
    for _ in 0..3 {
        assert!(s.review_claim(100, 1000, false).await.unwrap().is_some());
    }
    assert!(s.review_claim(100, 1000, false).await.unwrap().is_none());
    assert!(s.review_claim(100, 1000, true).await.unwrap().is_none());
    s.review_enqueue(Job::new("hover-user", line("食べ物"), true))
        .await
        .unwrap();
    assert!(
        s.review_claim(100, 1000, true)
            .await
            .unwrap()
            .unwrap()
            .interested
    );
    s.review_enqueue(Job::new("another-hover-user", line("食べ物"), true))
        .await
        .unwrap();
    assert!(s.review_claim(100, 1000, true).await.unwrap().is_none());
    assert!(s.review_claim(1101, 1000, true).await.unwrap().is_some());
}

#[tokio::test]
async fn nonlexical_captions_need_no_provider_and_permanent_failures_stop() {
    use savi_cloud::{auth::Auth, AppState};
    use std::sync::Arc;
    let store = Arc::new(InMemoryStore::default());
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
        ai: None,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    let result = analyze(state.clone(), &Job::new("no-ai", line("♪"), false))
        .await
        .unwrap();
    assert!(result.targets.is_empty());
    assert!(!result.defer);
    assert_eq!(
        analyze(state, &Job::new("no-ai", line("フニャポコサビ"), false))
            .await
            .err()
            .as_deref(),
        Some("needs_context"),
        "unknown lexical material is deferred, not silently discarded"
    );
    for error in [
        "provider_configuration",
        "provider_attention:review-analysis\
        -anthropic:401,review-analysis-openrouter:402",
    ] {
        store
            .review_enqueue(Job::new(error, line("食べる"), false))
            .await
            .unwrap();
        let claim =
            store.review_claim(100, 1000, false).await.unwrap().unwrap();
        store
            .review_finish(&claim, None, Some(error.into()), 101)
            .await
            .unwrap();
        assert_eq!(
            store
                .review_job(error, &claim.id)
                .await
                .unwrap()
                .unwrap()
                .status,
            "failed"
        );
        assert!(store
            .review_claim(100000, 1000, false)
            .await
            .unwrap()
            .is_none());
    }
}
