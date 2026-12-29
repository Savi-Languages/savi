use super::fixtures::{analysis, line};
use super::*;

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
