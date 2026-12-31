use super::fixtures::{analysis, enable, line};
use super::*;

async fn content_revision_contract(s: &dyn Store, user: &str) {
    use savi_cloud::review_pipeline::content::ContentCommit;
    enable(s, user).await;
    let mut old = Job::new(user, line("食べました"), false);
    old.status = "staged".into();
    s.review_enqueue(old.clone()).await.unwrap();
    assert!(
        s.review_claim(100, 1000, false).await.unwrap().is_none(),
        "partial upload is not runnable"
    );
    let first = ContentCommit {
        source_id: "capture-one".into(),
        episode_id: "test:1".into(),
        expected_revision: 0,
        analysis_ids: vec![old.id.clone()],
        deleted: false,
    };
    assert_eq!(
        s.review_commit_content(user, &first)
            .await
            .unwrap()
            .unwrap()
            .revision,
        1
    );
    assert_eq!(
        s.review_commit_content(user, &first)
            .await
            .unwrap()
            .unwrap()
            .revision,
        1,
        "lost acknowledgment is idempotent"
    );
    let stale = s.review_claim(101, 1000, false).await.unwrap().unwrap();
    // Existing practice survives a re-analysis as immutable actions.
    let original_analysis = analysis("食べました");
    let item = item_for(&old, &original_analysis.targets[0], 1);
    s.watch_review_save(user, item.clone()).await.unwrap();
    for (at, action) in [(102, "admit"), (103, "good")] {
        s.watch_review_action(
            user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: item.id.clone(),
                action: action.into(),
                at_ms: at,
            },
            20,
        )
        .await
        .unwrap();
    }
    let original = s.watch_review_list(user).await.unwrap().remove(0);
    let mut next = Job::new(user, line("食べます"), true);
    next.status = "staged".into();
    s.review_enqueue(next.clone()).await.unwrap();
    let second = ContentCommit {
        expected_revision: 1,
        analysis_ids: vec![next.id.clone()],
        ..first.clone()
    };
    assert!(s
        .review_commit_content("other-account", &second)
        .await
        .unwrap()
        .is_none());
    assert_eq!(
        s.review_commit_content(user, &second)
            .await
            .unwrap()
            .unwrap()
            .revision,
        2
    );
    assert!(
        s.review_commit_content(user, &first)
            .await
            .unwrap()
            .is_none(),
        "stale transcript cannot roll back current version"
    );
    assert!(
        !s.review_finish(&stale, Some(original_analysis), None, 104)
            .await
            .unwrap(),
        "retired worker lease is fenced"
    );
    assert!(s
        .review_publish(user, &old.id, 105)
        .await
        .unwrap()
        .is_empty());
    assert!(
        s.watch_review_list(user).await.unwrap().is_empty(),
        "retired source is not shown as practice"
    );
    assert!(s
        .watch_review_action(
            user,
            savi_cloud::watch_review::WatchAction {
                id: uuid::Uuid::new_v4(),
                item_id: item.id.clone(),
                action: "good".into(),
                at_ms: 106
            },
            20
        )
        .await
        .is_err());
    let claim = s.review_claim(107, 1000, false).await.unwrap().unwrap();
    assert_eq!(claim.id, next.id);
    s.review_finish(&claim, Some(analysis("食べます")), None, 108)
        .await
        .unwrap();
    s.review_publish(user, &next.id, 109).await.unwrap();
    let refreshed = s.watch_review_list(user).await.unwrap().remove(0);
    assert_eq!(refreshed.id, original.id);
    assert_eq!(refreshed.due_at_ms, original.due_at_ms);
    assert_eq!(
        serde_json::to_value(&refreshed.schedule).unwrap(),
        serde_json::to_value(&original.schedule).unwrap()
    );
    assert_eq!(refreshed.line_text, "食べます");
    let deleted = ContentCommit {
        expected_revision: 2,
        analysis_ids: vec![],
        deleted: true,
        ..second.clone()
    };
    assert_eq!(
        s.review_commit_content(user, &deleted)
            .await
            .unwrap()
            .unwrap()
            .revision,
        3
    );
    assert!(s.watch_review_list(user).await.unwrap().is_empty());
    assert!(
        s.review_commit_content(user, &second)
            .await
            .unwrap()
            .is_none(),
        "offline upload cannot undo source deletion"
    );
    // Explicitly committing a new policy's analysis of the same source text
    // must not inherit the older analysis ID's retired status.
    let mut upgraded = Job::new(user, line("食べました"), true);
    upgraded.id = hash(&format!("next-policy:{}", upgraded.id));
    upgraded.status = "staged".into();
    s.review_enqueue(upgraded.clone()).await.unwrap();
    let restore = ContentCommit {
        expected_revision: 3,
        analysis_ids: vec![upgraded.id.clone()],
        ..first
    };
    assert_eq!(
        s.review_commit_content(user, &restore)
            .await
            .unwrap()
            .unwrap()
            .revision,
        4
    );
    let claim = s.review_claim(110, 1000, false).await.unwrap().unwrap();
    assert_eq!(claim.id, upgraded.id);
    s.review_finish(&claim, Some(analysis("食べました")), None, 111)
        .await
        .unwrap();
    s.review_publish(user, &upgraded.id, 112).await.unwrap();
    assert_eq!(s.watch_review_list(user).await.unwrap().len(), 1);
    let current = s.watch_review_list(user).await.unwrap().remove(0);
    let deleted = ContentCommit {
        expected_revision: 4,
        ..deleted
    };
    s.review_commit_content(user, &deleted)
        .await
        .unwrap()
        .unwrap();
    retired_known(s, user, current).await;
}

async fn retired_known(
    s: &dyn Store,
    user: &str,
    current: savi_cloud::watch_review::WatchItem,
) {
    use savi_cloud::watch_review::WatchAction;
    let action = |name: &str| WatchAction {
        id: uuid::Uuid::new_v4(),
        item_id: current.id.clone(),
        action: name.into(),
        at_ms: 113,
    };
    s.watch_review_action(user, action("already_known"), 20)
        .await
        .unwrap()
        .unwrap();
    assert!(s.watch_review_list(user).await.unwrap().is_empty());
    assert!(s.saved_review_items(user).await.unwrap().is_empty());
    let marks = s.known_review_items(user).await.unwrap();
    assert_eq!(marks.len(), 1);
    let mark = &marks[0];
    assert_eq!(mark.id, current.id);
    assert_eq!(mark.focus, current.focus);
    assert!(mark.line_text.is_empty() && mark.context.is_empty());
    assert!(mark.episode_id.is_empty() && mark.meaning.is_empty());
    assert!(mark.learning_point.is_none() && mark.schedule.is_none());
    let mut other = current.clone();
    other.id = uuid::Uuid::new_v4().to_string();
    other.episode_id = "next-episode".into();
    other.learning_point = None;
    other.kind = "bookmark".into();
    other.state = "candidate".into();
    other.admitted_at_ms = None;
    other.schedule = None;
    let admit = WatchAction {
        item_id: other.id.clone(),
        ..action("admit")
    };
    s.watch_review_save(user, other).await.unwrap();
    let blocked = s
        .watch_review_action(user, admit.clone(), 20)
        .await
        .err()
        .expect("the retired mark must still block this word");
    assert!(blocked.to_string().contains("already marked known"));
    let undo = action("undo_known");
    for _ in 0..2 {
        let row = s
            .watch_review_action(user, undo.clone(), 20)
            .await
            .unwrap()
            .unwrap();
        assert!(row.line_text.is_empty() && row.context.is_empty());
        assert!(row.feedback.is_none());
    }
    assert!(s.known_review_items(user).await.unwrap().is_empty());
    let added = s
        .watch_review_action(user, admit, 20)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(added.state, "scheduled");
}

#[tokio::test]
async fn content_snapshots_fence_old_workers_and_preserve_review_history() {
    content_revision_contract(&InMemoryStore::default(), "content-revisions")
        .await;
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_content_revision_contract() {
    let Ok(url) = isolated_database_url().await else {
        return;
    };
    assert!(url::Url::parse(&url).unwrap().host_str() == Some("127.0.0.1"));
    let s = savi_cloud::store::PgStore::connect_for_tests(&url)
        .await
        .unwrap();
    s.migrate().await.unwrap();
    content_revision_contract(
        &s,
        &format!("source-contract-{}", uuid::Uuid::new_v4()),
    )
    .await;
}
