use super::fixtures::{analysis, line};
use super::*;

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
