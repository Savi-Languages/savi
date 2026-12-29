use super::fixtures::{enable, line};
use super::*;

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
