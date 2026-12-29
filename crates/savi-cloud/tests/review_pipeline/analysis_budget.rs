use super::fixtures::line;
use super::*;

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
