use super::fixtures::{analysis, enable, line};
use super::*;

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
