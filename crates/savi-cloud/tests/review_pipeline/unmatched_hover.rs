use super::fixtures::line;
use super::*;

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
