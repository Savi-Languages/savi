use super::fixtures::{analysis, enable, line};
use super::*;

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
