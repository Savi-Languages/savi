use super::fixtures::{analysis, enable, line};
use super::*;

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
