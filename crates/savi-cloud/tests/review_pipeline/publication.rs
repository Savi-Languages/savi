use super::fixtures::{analysis, enable, line};
use super::*;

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
