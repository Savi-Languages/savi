use savi_cloud::{
    review_pipeline::*,
    store::{InMemoryStore, Store},
};

fn line(text: &str) -> savi_cloud::watch_review::SaveItem {
    serde_json::from_value(serde_json::json!({
        "lang":"ja",
        "episodeId":"test:1",
        "lineStartMs":1000,
        "lineEndMs":3000,
        "lineText":text,
        "focus":"",
        "meaning":"",
        "reason":"",
        "kind":"hover",
        "dwellMs":1800
    }))
    .unwrap()
}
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
#[test]
fn dictionary_forms_share_identity_but_compounds_and_senses_do_not() {
    let a = savi_core::analyzer::AnalyzerRegistry::new();
    let first = candidates(&a, "食べる");
    let second = candidates(&a, "食べました");
    assert!(!first.is_empty());
    assert!(first
        .iter()
        .any(|x| second.iter().any(|y| x.point.id == y.point.id)));
    let food = candidates(&a, "食べ物");
    assert!(!first
        .iter()
        .any(|x| food.iter().any(|y| x.point.id == y.point.id)));
    assert!(second
        .iter()
        .all(|c| c.point.term != "ます" && c.point.term != "た"));
}
#[test]
fn ai_cannot_invent_a_point_or_claim_a_missing_seed() {
    let a = savi_core::analyzer::AnalyzerRegistry::new();
    let cs = candidates(&a, "食べました");
    let target = Target {
        familiarity: savi_cloud::review_pipeline::Familiarity::LikelyUnfamiliar,
        point: cs[0].point.clone(),
        quote: cs[0].quote.clone(),
        reason: "Useful verb in this sentence".into(),
        covered_by: Some("invented".into()),
    };
    assert!(validate(
        Analysis {
            targets: vec![target],
            ..Default::default()
        },
        &cs,
        &[]
    )
    .is_err());
}
#[tokio::test]
async fn bootstrap_is_one_time_and_confirmation_beats_later_imports() {
    let s = InMemoryStore::default();
    let k = Knowledge {
        id: "seed:one".into(),
        forms: vec!["食べる".into()],
        meaning: "eat".into(),
        source: "confirmed".into(),
        points: vec![],
    };
    assert!(s.review_import("a", vec![k.clone()]).await.unwrap());
    assert!(!s.review_import("a", vec![k]).await.unwrap());
    assert!(s
        .review_knowledge("b", &["食べる".into()])
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        s.review_knowledge("a", &["食べる".into()])
            .await
            .unwrap()
            .len(),
        1
    );
}

async fn enable(s: &dyn Store, user: &str) {
    for key in [
        "saviBackgroundReview",
        "saviSavePausedHovers",
        "saviAutoAdmit",
    ] {
        s.put_setting(user, key, true.into(), 1).await.unwrap();
    }
    s.put_setting(user, "saviDailyAdmissions", 20.into(), 1)
        .await
        .unwrap();
}
fn analysis(text: &str) -> Analysis {
    let a = savi_core::analyzer::AnalyzerRegistry::new();
    let cs = candidates(&a, text);
    let c = cs
        .iter()
        .find(|c| c.point.forms.iter().any(|f| f == "食べる"))
        .unwrap();
    Analysis {
        targets: vec![Target {
            familiarity:
                savi_cloud::review_pipeline::Familiarity::LikelyUnfamiliar,
            point: c.point.clone(),
            quote: c.quote.clone(),
            reason: "The eating meaning in this sentence".into(),
            covered_by: None,
        }],
        ..Default::default()
    }
}
async fn publication_contract(s: &dyn Store, user: &str) {
    enable(s, user).await;
    let mut j = Job::new(user, line("食べました"), false);
    s.review_enqueue(j.clone()).await.unwrap();
    let claim = s.review_claim(1000, 1000, false).await.unwrap().unwrap();
    s.review_finish(&claim, Some(analysis("食べました")), None, 1001)
        .await
        .unwrap();
    assert!(
        s.review_publish(user, &j.id, 1002)
            .await
            .unwrap()
            .is_empty(),
        "preparation is not learner interest"
    );
    j.interested = true;
    s.review_enqueue(j.clone()).await.unwrap();
    let items = s.review_publish(user, &j.id, 1003).await.unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].state, "scheduled");
    assert_eq!(
        s.review_publish(user, &j.id, 1004).await.unwrap()[0].admitted_at_ms,
        Some(1003)
    );
    let action = savi_cloud::watch_review::WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: items[0].id.clone(),
        action: "already_known".into(),
        at_ms: 1005,
    };
    s.watch_review_action(user, action.clone(), 20)
        .await
        .unwrap();
    s.watch_review_action(user, action, 20).await.unwrap();
    assert!(s.watch_review_list(user).await.unwrap().is_empty());
    let mut value = serde_json::to_value(line("食べない")).unwrap();
    value["lineStartMs"] = 5000.into();
    value["lineEndMs"] = 6000.into();
    let later = serde_json::from_value(value).unwrap();
    let later = Job::new(user, later, true);
    s.review_enqueue(later.clone()).await.unwrap();
    let claim = s.review_claim(1006, 1000, false).await.unwrap().unwrap();
    s.review_finish(&claim, Some(analysis("食べない")), None, 1007)
        .await
        .unwrap();
    assert!(
        s.review_publish(user, &later.id, 1008)
            .await
            .unwrap()
            .is_empty(),
        "known feedback fences even an older AI decision"
    );
    assert!(s
        .review_knowledge("other-user", &["食べる".into()])
        .await
        .unwrap()
        .is_empty());
}
#[tokio::test]
async fn known_feedback_is_immediate_and_blocks_prepared_conjugations() {
    publication_contract(&InMemoryStore::default(), "test").await;
}
#[tokio::test]
async fn a_late_bootstrap_fences_the_running_analysis() {
    let s = InMemoryStore::default();
    let j = Job::new("a", line("食べました"), true);
    s.review_enqueue(j).await.unwrap();
    let claim = s.review_claim(100, 1000, false).await.unwrap().unwrap();
    s.review_import(
        "a",
        vec![Knowledge {
            id: "seed".into(),
            forms: vec!["食べる".into()],
            meaning: "eat".into(),
            source: "confirmed".into(),
            points: vec![],
        }],
    )
    .await
    .unwrap();
    assert!(!s
        .review_finish(&claim, Some(analysis("食べました")), None, 101)
        .await
        .unwrap());
}
#[tokio::test]
async fn a_full_daily_budget_preserves_candidate_and_retries_next_day() {
    let s = InMemoryStore::default();
    enable(&s, "a").await;
    s.put_setting("a", "saviDailyAdmissions", 0.into(), 2)
        .await
        .unwrap();
    let j = Job::new("a", line("食べました"), true);
    s.review_enqueue(j.clone()).await.unwrap();
    let claim = s.review_claim(100, 1000, false).await.unwrap().unwrap();
    s.review_finish(&claim, Some(analysis("食べました")), None, 101)
        .await
        .unwrap();
    assert_eq!(
        s.review_publish("a", &j.id, 102).await.unwrap()[0].state,
        "candidate"
    );
    assert!(s.review_claim(103, 1000, false).await.unwrap().is_none());
    assert!(s
        .review_claim(86400000, 1000, false)
        .await
        .unwrap()
        .is_some());
}
async fn context_revision_contract(s: &dyn Store, user: &str) {
    use savi_cloud::review_pipeline::content::ContentCommit;
    let mut cue = serde_json::to_value(line("食べました")).unwrap();
    cue["context"] = serde_json::json!(["前の文"]);
    let mut old =
        Job::new(user, serde_json::from_value(cue.clone()).unwrap(), false);
    old.status = "staged".into();
    s.review_enqueue(old.clone()).await.unwrap();
    let mut hover = serde_json::to_value(line("食べました")).unwrap();
    hover["episodeId"] = "test_1".into();
    let hover = Job::new(user, serde_json::from_value(hover).unwrap(), true);
    assert_ne!(
        old.id, hover.id,
        "different context is a different analysis"
    );
    assert!(
        s.review_cue_job(user, &hover).await.unwrap().is_none(),
        "partial snapshot is not adopted"
    );
    let first = ContentCommit {
        source_id: "context-source".into(),
        episode_id: "test:1".into(),
        expected_revision: 0,
        analysis_ids: vec![old.id.clone()],
        deleted: false,
    };
    s.review_commit_content(user, &first)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        s.review_cue_job(user, &hover).await.unwrap().unwrap().id,
        old.id,
        "hover reuses prepared context"
    );
    s.review_enqueue(hover.clone()).await.unwrap();
    assert!(
        s.review_job(user, &old.id)
            .await
            .unwrap()
            .unwrap()
            .interested,
        "matching hover adopts the managed source identity"
    );
    assert!(s
        .review_cue_job("someone-else", &hover)
        .await
        .unwrap()
        .is_none());
    let item = item_for(&old, &analysis("食べました").targets[0], 1);
    s.watch_review_save(user, item).await.unwrap();
    assert_eq!(s.watch_review_list(user).await.unwrap().len(), 1);
    cue["context"] = serde_json::json!(["変わった前の文"]);
    let mut next =
        Job::new(user, serde_json::from_value(cue.clone()).unwrap(), false);
    next.status = "staged".into();
    assert_ne!(old.id, next.id);
    s.review_enqueue(next.clone()).await.unwrap();
    assert_eq!(
        s.review_cue_job(user, &hover).await.unwrap().unwrap().id,
        old.id,
        "uncommitted edit cannot replace prepared source"
    );
    s.review_commit_content(
        user,
        &ContentCommit {
            expected_revision: 1,
            analysis_ids: vec![next.id.clone()],
            ..first.clone()
        },
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        s.review_job(user, &old.id).await.unwrap().unwrap().status,
        "superseded"
    );
    assert!(
        s.watch_review_list(user).await.unwrap().is_empty(),
        "old-context practice stays hidden until fresh analysis validates it"
    );
    assert_eq!(
        s.review_cue_job(user, &hover).await.unwrap().unwrap().id,
        next.id
    );
    assert!(
        s.review_job(user, &next.id)
            .await
            .unwrap()
            .unwrap()
            .interested,
        "interest transfers to replacement context for the same cue"
    );
    cue["lineEndMs"] = serde_json::json!(3100);
    assert_ne!(
        Job::new(user, serde_json::from_value(cue).unwrap(), false).id,
        next.id,
        "audio boundary edits invalidate the source too"
    );
    s.review_commit_content(
        user,
        &ContentCommit {
            expected_revision: 2,
            analysis_ids: vec![],
            deleted: true,
            ..first
        },
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        s.review_cue_job(user, &hover)
            .await
            .unwrap()
            .unwrap()
            .status,
        "superseded",
        "different hover context cannot revive a deleted cue"
    );
}
#[tokio::test]
async fn context_edits_invalidate_analysis_and_hovers_reuse_committed_cues() {
    context_revision_contract(&InMemoryStore::default(), "context-user").await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_context_edits_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    assert!(url::Url::parse(&url).unwrap().host_str() == Some("127.0.0.1"));
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    context_revision_contract(
        &s,
        &format!("context-contract-{}", uuid::Uuid::new_v4()),
    )
    .await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_publication_and_restart_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    assert!(
        url::Url::parse(&url).unwrap().host_str() == Some("127.0.0.1"),
        "Use the isolated local review database only"
    );
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    publication_contract(&s, &format!("review-test-{}", uuid::Uuid::new_v4()))
        .await;
    let user = format!("review-capacity-{}", uuid::Uuid::new_v4());
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let template = Job::new(&user, line("食べました"), false);
    sqlx::query(
        "INSERT INTO review_analysis_jobs(user_id,id,payload,status) \
        SELECT $1,'prewarm:'||n,(jsonb_set($2::jsonb,'{id}',\
            to_jsonb('prewarm:'||n)))::text,'ready' FROM generate_series(1,\
                10000) n",
    )
    .bind(&user)
    .bind(serde_json::to_string(&template).unwrap())
    .execute(&pool)
    .await
    .unwrap();
    let hover = Job::new(&user, line("食べ物"), true);
    s.review_enqueue(hover.clone()).await.unwrap();
    assert!(
        s.review_job(&user, &hover.id)
            .await
            .unwrap()
            .unwrap()
            .interested
    );
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM review_analysis_jobs WHERE user_id=$1",
    )
    .bind(&user)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 10000, "eviction keeps the cache bounded");
    sqlx::query("DELETE FROM review_analysis_jobs WHERE user_id=$1")
        .bind(&user)
        .execute(&pool)
        .await
        .unwrap();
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

#[test]
fn polite_endings_cannot_be_reinterpreted_as_homophonic_content_words() {
    let a = savi_core::analyzer::AnalyzerRegistry::new();
    let cs = candidates(&a, "つながりました。");
    assert!(
        cs.iter().all(|c| c.point.term != "真下"),
        "ました is a polite ending, not the noun 真下"
    );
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
async fn familiarity_does_not_turn_missing_evidence_into_automatic_practice() {
    let s = InMemoryStore::default();
    enable(&s, "familiarity").await;
    for (n, decision) in ["likely_familiar", "uncertain", "likely_unfamiliar"]
        .iter()
        .enumerate()
    {
        let mut l = serde_json::to_value(line("食べました")).unwrap();
        l["lineStartMs"] = (1000 + n as i64 * 1000).into();
        l["lineEndMs"] = (2000 + n as i64 * 1000).into();
        let j =
            Job::new("familiarity", serde_json::from_value(l).unwrap(), true);
        s.review_enqueue(j.clone()).await.unwrap();
        let claim = s.review_claim(100, 1000, false).await.unwrap().unwrap();
        let mut a = serde_json::to_value(analysis("食べました")).unwrap();
        a["targets"][0]["familiarity"] = (*decision).into();
        let a = serde_json::from_value(a).unwrap();
        s.review_finish(&claim, Some(a), None, 101).await.unwrap();
        let rows = s.review_publish("familiarity", &j.id, 102).await.unwrap();
        if *decision == "likely_familiar" {
            assert!(rows.is_empty());
        } else {
            assert_eq!(
                rows[0].state,
                if *decision == "uncertain" {
                    "candidate"
                } else {
                    "scheduled"
                }
            );
        }
    }
}

#[test]
fn unclassified_old_analysis_defaults_to_uncertain() {
    let mut a = serde_json::to_value(analysis("食べました")).unwrap();
    a["targets"][0]
        .as_object_mut()
        .unwrap()
        .remove("familiarity");
    let a: Analysis = serde_json::from_value(a).unwrap();
    assert_eq!(
        serde_json::to_value(a).unwrap()["targets"][0]["familiarity"],
        "uncertain"
    );
}

#[tokio::test]
async fn explicit_learning_overrides_known_and_keeps_schedule_history() {
    let s = InMemoryStore::default();
    let user = "correction";
    enable(&s, user).await;
    let j = Job::new(user, line("食べました"), true);
    let item = item_for(&j, &analysis("食べました").targets[0], 100);
    s.watch_review_save(user, item.clone()).await.unwrap();
    for (n, action) in ["admit", "good", "already_known", "learn"]
        .iter()
        .enumerate()
    {
        s.watch_review_action(
            user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: item.id.clone(),
                action: (*action).into(),
                at_ms: 101 + n as i64,
            },
            20,
        )
        .await
        .unwrap();
    }
    let rows = s.watch_review_list(user).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].state, "scheduled");
    assert!(rows[0].feedback.is_none());
    assert_eq!(rows[0].schedule.unwrap().reviews, 1);
    let known = s
        .review_knowledge(user, &item.learning_point.as_ref().unwrap().forms)
        .await
        .unwrap();
    assert!(!is_covered(item.learning_point.as_ref().unwrap(), &known));
}

#[tokio::test]
async fn revision_and_undo_are_idempotent_and_account_scoped() {
    let s = InMemoryStore::default();
    let j = Job::new("undo", line("食べました"), true);
    let item = item_for(&j, &analysis("食べました").targets[0], 100);
    s.watch_review_save("undo", item.clone()).await.unwrap();
    let action = savi_cloud::watch_review::WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: item.id.clone(),
        action: "already_known".into(),
        at_ms: 101,
    };
    for _ in 0..2 {
        s.watch_review_action("undo", action.clone(), 20)
            .await
            .unwrap();
    }
    assert_eq!(s.review_revision("undo").await.unwrap(), 1);
    assert_eq!(s.review_revision("other").await.unwrap(), 0);
    s.watch_review_action(
        "undo",
        savi_cloud::watch_review::WatchAction {
            id: uuid::Uuid::new_v4(),
            action: "undo_known".into(),
            at_ms: 102,
            ..action
        },
        20,
    )
    .await
    .unwrap();
    assert_eq!(s.review_revision("undo").await.unwrap(), 2);
    let events = s.streams("undo", "ja").await.unwrap();
    assert_eq!(
        events.1.len(),
        2,
        "knowledge actions and word events commit together without retry \
             duplicates"
    );
    assert_eq!(events.1[0].occurred_at_ms, 101);
    assert_eq!(events.1[1].kind, savi_core::encounter::ActionKind::Flagged);
    assert_eq!(s.watch_review_list("undo").await.unwrap().len(), 1);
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

async fn provider_receipt_contract(s: &dyn Store, user: &str) {
    let j = Job::new(user, line("食べる"), false);
    s.review_enqueue(j.clone()).await.unwrap();
    let first = s.review_claim(100, 1000, false).await.unwrap().unwrap();
    let intent = brainbase::Run {
        thread_id: None,
        started_at_ms: 100,
    };
    assert!(s.review_provider_run(&first, intent.clone()).await.unwrap());
    assert!(
        !s.review_provider_run(&first, intent.clone()).await.unwrap(),
        "cannot create the same external run twice"
    );
    let receipt = brainbase::Run {
        thread_id: Some(uuid::Uuid::new_v4().to_string()),
        ..intent
    };
    assert!(s
        .review_provider_run(&first, receipt.clone())
        .await
        .unwrap());
    s.review_finish(&first, None, Some("provider_pending".into()), 101)
        .await
        .unwrap();
    let stored = s.review_job(user, &j.id).await.unwrap().unwrap();
    assert_eq!(stored.provider_run.unwrap().thread_id, receipt.thread_id);
    assert_eq!(
        stored.attempts, 0,
        "polling does not spend the failure budget"
    );
    let mut now = 10101;
    let mut second = s.review_claim(now, 1000, false).await.unwrap().unwrap();
    for wait in [
        "provider_pending",
        "analysis_daily_budget",
        "provider_budget_or_stale_lease",
    ] {
        for _ in 0..4 {
            s.review_finish(&second, None, Some("transient".into()), now)
                .await
                .unwrap();
            now += 1_000_000;
            second = s.review_claim(now, 1000, false).await.unwrap().unwrap();
        }
        assert_eq!(second.attempts, 5);
        s.review_finish(&second, None, Some(wait.into()), now)
            .await
            .unwrap();
        let row = s.review_job(user, &j.id).await.unwrap().unwrap();
        assert_eq!(row.status, "retry");
        assert_eq!(row.attempts, 0);
        now = row.available_at;
        second = s.review_claim(now, 1000, false).await.unwrap().unwrap();
        assert_eq!(
            second.provider_run.as_ref().unwrap().thread_id,
            receipt.thread_id
        );
    }
    assert!(
        !s.review_provider_run(&first, receipt).await.unwrap(),
        "stale worker cannot overwrite handle"
    );
    s.review_finish(
        &second,
        None,
        Some("brainbase_submission_unknown".into()),
        now + 1,
    )
    .await
    .unwrap();
    assert_eq!(
        s.review_job(user, &j.id).await.unwrap().unwrap().status,
        "failed"
    );
}
#[tokio::test]
async fn provider_receipt_survives_polling_and_fences_stale_workers() {
    provider_receipt_contract(&InMemoryStore::default(), "receipts").await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_provider_receipt_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    assert!(url::Url::parse(&url).unwrap().host_str() == Some("127.0.0.1"));
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    provider_receipt_contract(
        &s,
        &format!("receipts-{}", uuid::Uuid::new_v4()),
    )
    .await;
}

#[tokio::test]
async fn historical_identity_link_preserves_schedule_and_uses_baseline_coverage(
) {
    historical_link(&InMemoryStore::default(), false).await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_reclaim_after_fifth_success_preserves_history() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    historical_link(&s, true).await;
}

async fn historical_link(s: &dyn Store, restart: bool) {
    let user = "legacy";
    enable(s, user).await;
    s.review_import(
        user,
        vec![Knowledge {
            id: "baseline".into(),
            forms: vec!["食べる".into()],
            meaning: "eat".into(),
            source: "confirmed".into(),
            points: vec![],
        }],
    )
    .await
    .unwrap();
    let j = Job::new(user, line("食べました"), false);
    let mut old = item_for(&j, &analysis("食べました").targets[0], 100);
    old.id = "historical-id".into();
    old.learning_point = None;
    s.watch_review_save(user, old.clone()).await.unwrap();
    for (n, action) in ["admit", "good"].iter().enumerate() {
        s.watch_review_action(
            user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: old.id.clone(),
                action: (*action).into(),
                at_ms: 101 + n as i64,
            },
            20,
        )
        .await
        .unwrap();
    }
    let before = s.watch_review_list(user).await.unwrap()[0].clone();
    let mut j = j;
    j.interested = restart;
    s.review_enqueue(j.clone()).await.unwrap();
    let mut now = 1000;
    if restart {
        for _ in 0..4 {
            let c = s.review_claim(now, 1000, true).await.unwrap().unwrap();
            s.review_finish(&c, None, Some("transient".into()), now)
                .await
                .unwrap();
            now += 1_000_000;
        }
    }
    let claim = s.review_claim(now, 1000, false).await.unwrap().unwrap();
    let mut a = analysis("食べました");
    a.targets[0].covered_by = Some("baseline".into());
    s.review_finish(&claim, Some(a), None, now + 1)
        .await
        .unwrap();
    if restart {
        assert_eq!(claim.attempts, 5);
        let next = s.review_claim(now + 2, 1000, true).await.unwrap().unwrap();
        assert!(next.analysis.is_some());
        assert_ne!(next.lease, claim.lease);
        let known = s.review_all_knowledge(user).await.unwrap();
        assert!(!known
            .iter()
            .find(|k| k.id == "baseline")
            .unwrap()
            .points
            .is_empty());
        s.review_publish(user, &next.id, now + 3).await.unwrap();
    } else {
        s.review_reconcile(&claim).await.unwrap();
    }
    assert!(
        s.watch_review_list(user).await.unwrap().is_empty(),
        "baseline now covers the linked historical target"
    );
    let restored = s
        .watch_review_action(
            user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: old.id.clone(),
                action: "learn".into(),
                at_ms: 1002,
            },
            20,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(restored.id, before.id);
    assert_eq!(
        restored.schedule.unwrap().reviews,
        before.schedule.unwrap().reviews
    );
    assert_eq!(restored.line_text, before.line_text);
    assert!(restored.learning_point.is_some());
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
async fn provider_budget_wait_does_not_exhaust_failure_retries() {
    let s = InMemoryStore::default();
    let j = Job::new("budget", line("食べました"), false);
    s.review_enqueue(j.clone()).await.unwrap();
    for n in 0..8 {
        let now = 100 + n * 60001;
        let claim = s.review_claim(now, 1000, false).await.unwrap().unwrap();
        s.review_finish(
            &claim,
            None,
            Some("provider_budget_or_stale_lease".into()),
            now,
        )
        .await
        .unwrap();
        let saved = s.review_job("budget", &j.id).await.unwrap().unwrap();
        assert_eq!(saved.status, "retry");
        assert_eq!(saved.attempts, 0);
        assert!(s
            .review_claim(now + 1, 1000, false)
            .await
            .unwrap()
            .is_none());
    }
}

async fn shared_word_corrections_contract(s: &dyn Store, user: &str) {
    use savi_core::{encounter::LearningAction, sync::EventBatch};
    enable(s, user).await;
    let a = analysis("食べました");
    let point = &a.targets[0].point;
    let mut known = LearningAction::marked_known("ja", "食べる");
    known.occurred_at_ms = 100;
    let batch = EventBatch {
        actions: vec![known.clone()],
        ..Default::default()
    };
    s.ingest(user, batch.clone()).await.unwrap();
    let revision = s.review_revision(user).await.unwrap();
    assert!(revision > 0);
    s.ingest(user, batch).await.unwrap();
    assert_eq!(s.review_revision(user).await.unwrap(), revision);
    assert!(is_covered(
        point,
        &s.review_knowledge(user, &point.forms).await.unwrap()
    ));
    assert!(!is_covered(
        point,
        &s.review_knowledge("another-account", &point.forms)
            .await
            .unwrap()
    ));
    let job = Job::new(user, line("食べました"), true);
    s.review_enqueue(job.clone()).await.unwrap();
    let claim = s.review_claim(100, 1000, false).await.unwrap().unwrap();
    s.review_finish(&claim, Some(a.clone()), None, 101)
        .await
        .unwrap();
    assert!(s
        .review_publish(user, &job.id, 102)
        .await
        .unwrap()
        .is_empty());
    let mut learning = LearningAction::flagged("ja", "食べる", None);
    learning.occurred_at_ms = 200;
    s.ingest(
        user,
        EventBatch {
            actions: vec![learning],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(is_learning(
        point,
        &s.review_knowledge(user, &point.forms).await.unwrap()
    ));
    // Late arrival of an old Known tap must not reverse the correction.
    known.id = uuid::Uuid::new_v4().to_string();
    known.occurred_at_ms = 150;
    s.ingest(
        user,
        EventBatch {
            actions: vec![known],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(!is_covered(
        point,
        &s.review_knowledge(user, &point.forms).await.unwrap()
    ));
    // A newer scoped Review correction wins over that generic word event.
    let mut later = LearningAction::marked_known("ja", "食べる");
    later.occurred_at_ms = 300;
    later.source = Some("watch-review:item".into());
    s.ingest(
        user,
        EventBatch {
            actions: vec![later],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(s
        .review_knowledge(user, &point.forms)
        .await
        .unwrap()
        .is_empty());
}
#[tokio::test]
async fn generic_word_corrections_reach_review_and_reject_old_offline_actions()
{
    shared_word_corrections_contract(&InMemoryStore::default(), "shared-words")
        .await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_shared_word_corrections_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    assert!(url::Url::parse(&url).unwrap().host_str() == Some("127.0.0.1"));
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    let user = format!("word-contract-{}", uuid::Uuid::new_v4());
    shared_word_corrections_contract(&s, &user).await;
}

async fn content_revision_contract(s: &dyn Store, user: &str) {
    use savi_cloud::review_pipeline::content::ContentCommit;
    enable(s, user).await;
    let mut old = Job::new(user, line("食べました"), false);
    old.status = "staged".into();
    s.review_enqueue(old.clone()).await.unwrap();
    assert!(
        s.review_claim(100, 1000, false).await.unwrap().is_none(),
        "partial upload is not runnable"
    );
    let first = ContentCommit {
        source_id: "capture-one".into(),
        episode_id: "test:1".into(),
        expected_revision: 0,
        analysis_ids: vec![old.id.clone()],
        deleted: false,
    };
    assert_eq!(
        s.review_commit_content(user, &first)
            .await
            .unwrap()
            .unwrap()
            .revision,
        1
    );
    assert_eq!(
        s.review_commit_content(user, &first)
            .await
            .unwrap()
            .unwrap()
            .revision,
        1,
        "lost acknowledgment is idempotent"
    );
    let stale = s.review_claim(101, 1000, false).await.unwrap().unwrap();
    // Existing practice survives a re-analysis as immutable actions.
    let original_analysis = analysis("食べました");
    let item = item_for(&old, &original_analysis.targets[0], 1);
    s.watch_review_save(user, item.clone()).await.unwrap();
    for (at, action) in [(102, "admit"), (103, "good")] {
        s.watch_review_action(
            user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: item.id.clone(),
                action: action.into(),
                at_ms: at,
            },
            20,
        )
        .await
        .unwrap();
    }
    let original = s.watch_review_list(user).await.unwrap().remove(0);
    let mut next = Job::new(user, line("食べます"), true);
    next.status = "staged".into();
    s.review_enqueue(next.clone()).await.unwrap();
    let second = ContentCommit {
        expected_revision: 1,
        analysis_ids: vec![next.id.clone()],
        ..first.clone()
    };
    assert!(s
        .review_commit_content("other-account", &second)
        .await
        .unwrap()
        .is_none());
    assert_eq!(
        s.review_commit_content(user, &second)
            .await
            .unwrap()
            .unwrap()
            .revision,
        2
    );
    assert!(
        s.review_commit_content(user, &first)
            .await
            .unwrap()
            .is_none(),
        "stale transcript cannot roll back current version"
    );
    assert!(
        !s.review_finish(&stale, Some(original_analysis), None, 104)
            .await
            .unwrap(),
        "retired worker lease is fenced"
    );
    assert!(s
        .review_publish(user, &old.id, 105)
        .await
        .unwrap()
        .is_empty());
    assert!(
        s.watch_review_list(user).await.unwrap().is_empty(),
        "retired source is not shown as practice"
    );
    assert!(s
        .watch_review_action(
            user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: item.id.clone(),
                action: "good".into(),
                at_ms: 106
            },
            20
        )
        .await
        .is_err());
    let claim = s.review_claim(107, 1000, false).await.unwrap().unwrap();
    assert_eq!(claim.id, next.id);
    s.review_finish(&claim, Some(analysis("食べます")), None, 108)
        .await
        .unwrap();
    s.review_publish(user, &next.id, 109).await.unwrap();
    let refreshed = s.watch_review_list(user).await.unwrap().remove(0);
    assert_eq!(refreshed.id, original.id);
    assert_eq!(refreshed.due_at_ms, original.due_at_ms);
    assert_eq!(
        serde_json::to_value(&refreshed.schedule).unwrap(),
        serde_json::to_value(&original.schedule).unwrap()
    );
    assert_eq!(refreshed.line_text, "食べます");
    let deleted = ContentCommit {
        expected_revision: 2,
        analysis_ids: vec![],
        deleted: true,
        ..second.clone()
    };
    assert_eq!(
        s.review_commit_content(user, &deleted)
            .await
            .unwrap()
            .unwrap()
            .revision,
        3
    );
    assert!(s.watch_review_list(user).await.unwrap().is_empty());
    assert!(
        s.review_commit_content(user, &second)
            .await
            .unwrap()
            .is_none(),
        "offline upload cannot undo source deletion"
    );
    // Explicitly committing a new policy's analysis of the same source text
    // must not inherit the older analysis ID's retired status.
    let mut upgraded = Job::new(user, line("食べました"), true);
    upgraded.id = hash(&format!("next-policy:{}", upgraded.id));
    upgraded.status = "staged".into();
    s.review_enqueue(upgraded.clone()).await.unwrap();
    let restore = ContentCommit {
        expected_revision: 3,
        analysis_ids: vec![upgraded.id.clone()],
        ..first
    };
    assert_eq!(
        s.review_commit_content(user, &restore)
            .await
            .unwrap()
            .unwrap()
            .revision,
        4
    );
    let claim = s.review_claim(110, 1000, false).await.unwrap().unwrap();
    assert_eq!(claim.id, upgraded.id);
    s.review_finish(&claim, Some(analysis("食べました")), None, 111)
        .await
        .unwrap();
    s.review_publish(user, &upgraded.id, 112).await.unwrap();
    assert_eq!(s.watch_review_list(user).await.unwrap().len(), 1);
}
#[tokio::test]
async fn content_snapshots_fence_old_workers_and_preserve_review_history() {
    content_revision_contract(&InMemoryStore::default(), "content-revisions")
        .await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_content_revision_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    assert!(url::Url::parse(&url).unwrap().host_str() == Some("127.0.0.1"));
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    content_revision_contract(
        &s,
        &format!("source-contract-{}", uuid::Uuid::new_v4()),
    )
    .await;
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

async fn analysis_budget_contract(s: &dyn Store, user: &str) {
    let first = Job::new(user, line("食べる"), false);
    s.review_enqueue(first).await.unwrap();
    let a = s.review_claim(100, 1000, false).await.unwrap().unwrap();
    assert!(s.review_reserve_analysis(&a, 101, 1, 1).await.unwrap());
    assert!(
        s.review_reserve_analysis(&a, 102, 1, 1).await.unwrap(),
        "same leased start is idempotent"
    );
    s.review_finish(&a, Some(Analysis::default()), None, 103)
        .await
        .unwrap();
    assert!(
        !s.review_reserve_analysis(&a, 104, 1, 1).await.unwrap(),
        "completed lease cannot reserve again"
    );
    s.review_enqueue(Job::new(user, line("食べ物"), false))
        .await
        .unwrap();
    let b = s.review_claim(105, 1000, false).await.unwrap().unwrap();
    assert!(
        !s.review_reserve_analysis(&b, 106, 1, 10).await.unwrap(),
        "account cap is independent of global capacity"
    );
    s.review_finish(&b, None, Some("analysis_daily_budget".into()), 107)
        .await
        .unwrap();
    let waiting = s.review_job(user, &b.id).await.unwrap().unwrap();
    assert_eq!(waiting.attempts, 0);
    assert_eq!(waiting.available_at, 86400000);
    assert!(s
        .review_progress(user)
        .await
        .unwrap()
        .iter()
        .any(|p| p["status"] == "budget_wait"));
    let other = format!("{user}-other");
    s.review_enqueue(Job::new(&other, line("図書館"), false))
        .await
        .unwrap();
    let c = s.review_claim(108, 1000, false).await.unwrap().unwrap();
    assert!(
        !s.review_reserve_analysis(&c, 109, 10, 1).await.unwrap(),
        "global cap spans accounts"
    );
    s.review_finish(&c, None, Some("analysis_daily_budget".into()), 110)
        .await
        .unwrap();
    assert!(s
        .review_claim(86400000 - 1, 1000, false)
        .await
        .unwrap()
        .is_none());
    let next = s
        .review_claim(86400000, 1000, false)
        .await
        .unwrap()
        .unwrap();
    assert!(
        s.review_reserve_analysis(&next, 86400001, 1, 1)
            .await
            .unwrap(),
        "next UTC day resumes retained work"
    );
    s.review_finish(&next, Some(Analysis::default()), None, 86400002)
        .await
        .unwrap();
    // Leave the shared PostgreSQL fixture with no runnable test jobs.
    if let Some(last) = s.review_claim(86400003, 1000, false).await.unwrap() {
        s.review_finish(&last, Some(Analysis::default()), None, 86400004)
            .await
            .unwrap();
    }
    // Background preparation cannot consume the final quarter reserved for
    // hovers.
    let day2 = 2 * 86400000;
    for n in 0..3 {
        s.review_enqueue(Job::new(user, line(&format!("予算{n}")), false))
            .await
            .unwrap();
        let claim = s.review_claim(day2, 1000, false).await.unwrap().unwrap();
        assert!(s
            .review_reserve_analysis(&claim, day2 + 1, 4, 20)
            .await
            .unwrap());
        s.review_finish(&claim, Some(Analysis::default()), None, day2 + 2)
            .await
            .unwrap();
    }
    let mut hover = Job::new(user, line("予算ほか"), false);
    s.review_enqueue(hover.clone()).await.unwrap();
    let background = s
        .review_claim(day2 + 3, 1000, false)
        .await
        .unwrap()
        .unwrap();
    assert!(!s
        .review_reserve_analysis(&background, day2 + 4, 4, 20)
        .await
        .unwrap());
    s.review_finish(
        &background,
        None,
        Some("analysis_daily_budget".into()),
        day2 + 5,
    )
    .await
    .unwrap();
    hover.interested = true;
    s.review_enqueue(hover).await.unwrap();
    let promoted = s.review_claim(day2 + 6, 1000, true).await.unwrap().unwrap();
    assert!(
        s.review_reserve_analysis(&promoted, day2 + 7, 4, 20)
            .await
            .unwrap(),
        "hover wakes budget-waiting preparation and uses reserved allowance"
    );
    s.review_finish(&promoted, None, Some("disabled".into()), day2 + 8)
        .await
        .unwrap();
}
#[tokio::test]
async fn daily_analysis_budget_is_durable_and_distinct_from_admissions() {
    analysis_budget_contract(&InMemoryStore::default(), "budget").await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_daily_analysis_budget_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    assert!(url::Url::parse(&url).unwrap().host_str() == Some("127.0.0.1"));
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    // Only this isolated test ledger is reset; no application or learner rows.
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    sqlx::query("DELETE FROM review_analysis_starts")
        .execute(&pool)
        .await
        .unwrap();
    analysis_budget_contract(
        &s,
        &format!("daily-budget-{}", uuid::Uuid::new_v4()),
    )
    .await;
}

async fn early_interest_contract(s: &dyn Store, user: &str) {
    use savi_cloud::review_pipeline::content::ContentCommit;
    let early = Job::new(user, line("食べました"), true);
    assert_eq!(s.review_enqueue(early.clone()).await.unwrap(), early.id);
    let item = item_for(&early, &analysis("食べました").targets[0], 1);
    s.watch_review_save(user, item).await.unwrap();
    let mut full = serde_json::to_value(line("食べました")).unwrap();
    full["context"] = serde_json::json!(["完全な字幕の前の文"]);
    let mut prepared =
        Job::new(user, serde_json::from_value(full).unwrap(), false);
    prepared.status = "staged".into();
    s.review_enqueue(prepared.clone()).await.unwrap();
    let manifest = ContentCommit {
        source_id: "first-full-source".into(),
        episode_id: "test:1".into(),
        expected_revision: 0,
        analysis_ids: vec![prepared.id.clone()],
        deleted: false,
    };
    s.review_commit_content(user, &manifest)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        s.review_job(user, &early.id).await.unwrap().unwrap().status,
        "superseded",
        "early hover variants are retired with the committed snapshot"
    );
    assert!(
        s.review_job(user, &prepared.id)
            .await
            .unwrap()
            .unwrap()
            .interested,
        "early interest transfers to current context"
    );
    assert!(s.watch_review_list(user).await.unwrap().is_empty());
    assert_eq!(
        s.review_enqueue(early).await.unwrap(),
        prepared.id,
        "enqueue itself resolves current identity under the source lock"
    );
    s.review_commit_content(
        user,
        &ContentCommit {
            expected_revision: 1,
            analysis_ids: vec![],
            deleted: true,
            ..manifest
        },
    )
    .await
    .unwrap()
    .unwrap();
    let delayed = s
        .review_enqueue(Job::new(user, line("まだ登録していなかった文"), true))
        .await
        .unwrap();
    assert_eq!(
        s.review_job(user, &delayed).await.unwrap().unwrap().status,
        "superseded",
        "late offline hover cannot introduce a new cue into a deleted episode"
    );
}
#[tokio::test]
async fn source_registration_keeps_early_interest_without_stale_variants() {
    early_interest_contract(&InMemoryStore::default(), "early-interest").await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_early_interest_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    assert!(url::Url::parse(&url).unwrap().host_str() == Some("127.0.0.1"));
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    early_interest_contract(
        &s,
        &format!("early-interest-{}", uuid::Uuid::new_v4()),
    )
    .await;
}

#[tokio::test]
async fn status_and_profile_are_bounded_without_transcript_or_baseline() {
    let s = InMemoryStore::default();
    let records = (0..1438)
        .map(|n| Knowledge {
            id: format!("seed:{n:04}"),
            forms: vec!["食べる".into(); 30],
            meaning: "説明".repeat(600),
            source: "confirmed".into(),
            points: vec![],
        })
        .collect();
    s.review_import("a", records).await.unwrap();
    let profile = s.review_profile("a").await.unwrap();
    assert_eq!(profile["recordCount"], 1438);
    assert_eq!(profile["sample"].as_array().unwrap().len(), 64);
    assert!(profile.to_string().len() < 64 * 1024);
    let job = Job::new("a", line("秘密の字幕を読む"), false);
    s.review_enqueue(job).await.unwrap();
    let status = s.review_recent("a").await.unwrap();
    assert!(!serde_json::to_string(&status).unwrap().contains("秘密"));
    assert!(s.review_profile("b").await.unwrap()["sample"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[cfg(feature = "postgres")]
async fn isolated_database_url() -> Result<String, Box<dyn std::error::Error>> {
    let base = std::env::var("SAVI_REVIEW_TEST_DATABASE_URL")?;
    let mut parsed =
        url::Url::parse(&base).expect("invalid SAVI_REVIEW_TEST_DATABASE_URL");
    assert_eq!(
        parsed.host_str(),
        Some("127.0.0.1"),
        "Never run contract fixtures against a remote database"
    );
    assert!(matches!(parsed.port(), Some(55439 | 55441)));
    let pool = sqlx::PgPool::connect(&base)
        .await
        .expect("configured PostgreSQL fixture database must be reachable");
    let name = format!("savi79_contract_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!(
        "CREATE DATABASE {name} TEMPLATE template0 ENCODING \
        'UTF8'"
    ))
    .execute(&pool)
    .await
    .expect(
        "configured PostgreSQL fixture \
            database must allow isolated database creation",
    );
    pool.close().await;
    parsed.set_path(&format!("/{name}"));
    Ok(parsed.to_string())
}

async fn reading_arrival_contract(s: &dyn Store, user: &str) {
    let sentences = (0..57)
        .map(|n| serde_json::json!({ "text": format!("猫が歩く。{n}") }))
        .collect::<Vec<_>>();
    let document: savi_cloud::reading::Document =
        serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "title": "Automatic reading",
            "author": "QA",
            "lang": "ja",
            "sentences": sentences,
        }))
        .unwrap();
    let id = document.id.clone();
    s.reading_create(
        user,
        savi_cloud::reading::Record {
            document,
            progress: Default::default(),
            version: 1,
            updated_at_ms: 1,
        },
    )
    .await
    .unwrap();
    assert!(
        !s.review_ingest_reading(1).await.unwrap(),
        "no preparation before opt-in"
    );
    s.put_setting(user, "saviBackgroundReview", true.into(), 2)
        .await
        .unwrap();
    for _ in 0..3 {
        assert!(s.review_ingest_reading(3).await.unwrap());
    }
    assert!(
        !s.review_ingest_reading(3).await.unwrap(),
        "completed source must stop producing work"
    );
    assert_eq!(s.review_recent(user).await.unwrap().len(), 57);
    assert!(
        s.watch_review_list(user).await.unwrap().is_empty(),
        "preparation alone never admits practice"
    );
    let job = s.review_claim(5, 1000, false).await.unwrap().unwrap();
    let value = serde_json::to_value(job).unwrap();
    assert!(value["line"]["episodeId"]
        .as_str()
        .unwrap()
        .starts_with(&format!("reading:{id}:")));
    assert_eq!(value["line"]["textTiming"], "untimed");
    assert_eq!(value["line"]["lineEndMs"], 0);
    let snapshot = s.review_all_knowledge(user).await.unwrap();
    assert!(snapshot.is_empty());
    let progress = s.review_progress(user).await.unwrap();
    assert!(progress.len() <= 2, "status grouped per book: {progress:?}");
}
#[tokio::test]
async fn reading_arrival_prepares_in_bounded_batches_without_opening_review() {
    reading_arrival_contract(&InMemoryStore::default(), "a").await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_reading_arrival_and_bounded_projection_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    reading_arrival_contract(&s, "qa").await;
    s.put_setting("qa", "saviBackgroundReview", false.into(), 6)
        .await
        .unwrap();
    // Include the first sentence whose lease has now expired.
    for _ in 0..57 {
        let c = s.review_claim(2000, 1000, false).await.unwrap().unwrap();
        s.review_finish(&c, None, Some("disabled".into()), 2001)
            .await
            .unwrap();
    }
    assert!(s.review_claim(3000, 1000, false).await.unwrap().is_none());
    s.put_setting("qa", "saviBackgroundReview", true.into(), 3001)
        .await
        .unwrap();
    let mut seen = std::collections::HashSet::new();
    for _ in 0..57 {
        let c = s.review_claim(3002, 1000, false).await.unwrap().unwrap();
        assert!(seen.insert(c.id.clone()));
        s.review_finish(&c, Some(Analysis::default()), None, 3003)
            .await
            .unwrap();
    }
    assert!(s.review_claim(3004, 1000, false).await.unwrap().is_none());
    let rows = (0..1438)
        .map(|n| Knowledge {
            id: format!("seed:{n}"),
            forms: vec![format!("単語{n}")],
            meaning: "説明".repeat(900),
            source: "confirmed".into(),
            points: vec![],
        })
        .collect();
    s.review_import("baseline", rows).await.unwrap();
    assert!(s
        .review_knowledge("baseline", &[])
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        s.review_knowledge("baseline", &["単語1".into()])
            .await
            .unwrap()
            .len(),
        1
    );
    let profile = s.review_profile("baseline").await.unwrap();
    assert_eq!(profile["recordCount"], 1438);
    assert!(profile.to_string().len() < 64 * 1024);
}

#[test]
fn model_selects_short_ids_and_cannot_rewrite_dictionary_identity_or_quote() {
    let cs = candidates(
        &savi_core::analyzer::AnalyzerRegistry::default(),
        "食べました",
    );
    let raw = serde_json::json!({"defer":false,
        "targets":[{"candidateId":0,
        "point":{"id":"invented"},
        "quote":"invented",
        "reason":"Exact supplied meaning",
        "coveredBy":null,
    "familiarity":"uncertain"}]});
    let selected = parse_selection(&raw.to_string(), &cs).unwrap();
    assert_eq!(selected.targets[0].point.id, cs[0].point.id);
    assert_eq!(selected.targets[0].quote, cs[0].quote);
    assert!(
        parse_selection(r#"{"targets":[{"candidateId":999999}]}"#, &cs)
            .is_err()
    );
    assert!(
        parse_selection(r#"{"targets":[{"candidateId":-1}]}"#, &cs).is_err()
    );
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_abandoned_staging_expires_without_deleting_hover_evidence() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    let store = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    let pool = sqlx::PgPool::connect(&url).await.unwrap();
    let mut abandoned = Job::new("expiry", line("食べる"), false);
    abandoned.status = "staged".into();
    let mut interested = Job::new("expiry", line("食べ物"), true);
    interested.status = "staged".into();
    store.review_enqueue(abandoned.clone()).await.unwrap();
    store.review_enqueue(interested.clone()).await.unwrap();
    sqlx::query(
        "UPDATE review_analysis_jobs SET created_at=0 WHERE user_id='expiry'",
    )
    .execute(&pool)
    .await
    .unwrap();
    store
        .review_enqueue(Job::new("expiry", line("図書館"), false))
        .await
        .unwrap();
    assert!(store
        .review_job("expiry", &abandoned.id)
        .await
        .unwrap()
        .is_none());
    assert!(store
        .review_job("expiry", &interested.id)
        .await
        .unwrap()
        .is_some());
}

async fn unmatched_hover_contract(s: &dyn Store, user: &str) {
    use content::ContentCommit;
    let before = Job::new(user, line("食べました\nよ"), true);
    s.review_enqueue(before.clone()).await.unwrap();
    let mut source = Job::new(user, line("食べましたよ"), false);
    source.status = "staged".into();
    s.review_enqueue(source.clone()).await.unwrap();
    let commit = ContentCommit {
        source_id: "mismatch".into(),
        episode_id: "test:1".into(),
        expected_revision: 0,
        analysis_ids: vec![source.id],
        deleted: false,
    };
    s.review_commit_content(user, &commit)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        s.review_job(user, &before.id)
            .await
            .unwrap()
            .unwrap()
            .status,
        "queued",
        "first capture must not retire independently recorded hover evidence"
    );
    let after = Job::new(user, line("食べました よ"), true);
    s.review_enqueue(after.clone()).await.unwrap();
    assert_eq!(s.review_job(
        user,
        &after.id
        ).await.unwrap().unwrap().status,
        "queued",
    "a current hover need not match a different subtitle track byte-for-byte");
    s.review_commit_content(
        user,
        &ContentCommit {
            expected_revision: 1,
            analysis_ids: vec![],
            deleted: true,
            ..commit
        },
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        s.review_job(user, &before.id)
            .await
            .unwrap()
            .unwrap()
            .status,
        "superseded"
    );
    assert_eq!(
        s.review_job(user, &after.id).await.unwrap().unwrap().status,
        "superseded"
    );
}
#[tokio::test]
async fn independent_hover_evidence_survives_a_different_captured_track() {
    unmatched_hover_contract(&InMemoryStore::default(), "mismatch").await;
}
#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_independent_hover_evidence_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    unmatched_hover_contract(&s, "mismatch").await;
}

#[test]
fn explicit_sense_confirmation_cannot_be_reinterpreted_as_another_sense() {
    let cs =
        candidates(&savi_core::analyzer::AnalyzerRegistry::new(), "食べる");
    let c = &cs[0];
    let seed = Knowledge {
        id: "known:other-sense".into(),
        forms: c.point.forms.clone(),
        meaning: "different contextual sense".into(),
        source: "confirmed".into(),
        points: vec!["other-sense".into()],
    };
    let a = Analysis {
        targets: vec![Target {
            point: c.point.clone(),
            quote: c.quote.clone(),
            reason: "Same spelling".into(),
            covered_by: Some(seed.id.clone()),
            familiarity: Familiarity::LikelyFamiliar,
        }],
        ..Default::default()
    };
    assert_eq!(
        validate(a.clone(), &cs, &[seed.clone()]).err().as_deref(),
        Some("unsupported_coverage")
    );
    let matching = Knowledge {
        points: vec![c.point.id.clone()],
        ..seed
    };
    assert!(
        validate(a, &cs, &[matching]).is_ok(),
        "the explicitly confirmed sense remains supported"
    );
}

async fn lease_expiry_contract(s: &dyn Store) {
    enable(s, "expiry").await;
    let job = Job::new("expiry", line("食べました"), false);
    s.review_enqueue(job).await.unwrap();
    let claim = s.review_claim(100, 1000, false).await.unwrap().unwrap();
    assert_eq!(claim.available_at, 1100);
    assert!(!s
        .review_finish(&claim, None, Some("failure".into()), 1100)
        .await
        .unwrap());
    let next = s.review_claim(1100, 1000, false).await.unwrap().unwrap();
    assert_ne!(next.lease, claim.lease);
    assert!(s
        .review_finish(&next, Some(Analysis::default()), None, 1101)
        .await
        .unwrap());
}

#[tokio::test]
async fn expired_review_lease_cannot_commit_before_reclaim() {
    lease_expiry_contract(&InMemoryStore::default()).await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_expired_review_lease_cannot_commit_before_reclaim() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    let store = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    lease_expiry_contract(&store).await;
}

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
