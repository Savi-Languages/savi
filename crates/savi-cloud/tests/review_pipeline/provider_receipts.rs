use super::fixtures::line;
use super::*;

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
