use super::fixtures::{app, app_with_store, item, req};
use super::*;

#[tokio::test]
async fn spotify_untimed_bookmarks_dedupe_by_text_and_keep_timing_absent() {
    let a = app();
    let mut b = item();
    b["episodeId"] = serde_json::json!("spotify:track:1234567890123456789012");
    b["kind"] = serde_json::json!("bookmark");
    b["textTiming"] = serde_json::json!("untimed");
    b["lineStartMs"] = serde_json::json!(0);
    b["lineEndMs"] = serde_json::json!(0);
    let (status, first) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["textTiming"], "untimed");
    assert_eq!(first["state"], "bookmark");
    let path = format!("/v2/watch-review/{}", first["id"].as_str().unwrap());
    let listening = serde_json::json!({"rating": "listening"});
    assert_eq!(
        req(&a, "Bearer dev:a", "PUT", &path, listening).await.0,
        StatusCode::BAD_REQUEST
    );
    let (_, retry) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_eq!(first["id"], retry["id"]);
    b["lineText"] = serde_json::json!("Another real line of supplied text");
    let (_, other) =
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b.clone()).await;
    assert_ne!(first["id"], other["id"]);
    b["lineEndMs"] = serde_json::json!(3000);
    assert_eq!(
        req(&a, "Bearer dev:a", "POST", "/v2/watch-review", b)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn untimed_targets_share_direct_and_legacy_schedules_across_parents() {
    use savi_cloud::{store::Store, watch_review::WatchItem};
    use sha2::{Digest, Sha256};

    for legacy in [false, true] {
        let store = Arc::new(InMemoryStore::default());
        let a = app_with_store(store.clone(), None);
        let auth = "Bearer dev:a";
        let path = "/v2/watch-review";
        let line = |focus: &str| {
            let mut b = item();
            b["textTiming"] = "untimed".into();
            b["lineStartMs"] = 0.into();
            b["lineEndMs"] = 0.into();
            b["lineText"] = "猫と犬と鳥".into();
            b["focus"] = focus.into();
            b
        };
        let (status, cat) = req(&a, auth, "POST", path, line("猫")).await;
        assert_eq!(status, StatusCode::OK);
        let cat_id = cat["id"].as_str().unwrap();
        let old_key = serde_json::to_vec(&("untimed", cat_id, "犬")).unwrap();
        let legacy_id = format!("{:x}", Sha256::digest(old_key));
        let key = serde_json::to_vec(&(
            "untimed",
            "ja",
            "netflix:1",
            "猫と犬と鳥",
            "犬",
        ))
        .unwrap();
        let mut bookmark: WatchItem =
            serde_json::from_value(cat.clone()).unwrap();
        bookmark.id = format!("{:x}", Sha256::digest(key));
        bookmark.focus = "犬".into();
        bookmark.kind = "bookmark".into();
        bookmark.state = "bookmark".into();
        let bookmark_id = bookmark.id.clone();
        store.watch_review_save("a", bookmark).await.unwrap();
        if legacy {
            let mut child: WatchItem =
                serde_json::from_value(cat.clone()).unwrap();
            child.id = legacy_id.clone();
            child.focus = "犬".into();
            store.watch_review_save("a", child.clone()).await.unwrap();
            child.created_at_ms += 1;
            child.id = "later-legacy-dog".into();
            store.watch_review_save("a", child).await.unwrap();
        }
        let target =
            serde_json::json!({"targets":[{"quote":"犬","focus":"犬"}]});
        let url = format!("{path}/{cat_id}/targets");
        let (status, selected) =
            req(&a, auth, "POST", &url, target.clone()).await;
        assert_eq!(status, StatusCode::OK, "{selected}");
        let id = selected["items"][0]["id"].as_str().unwrap();
        if legacy {
            assert_eq!(id, legacy_id);
        }
        assert_ne!(id, bookmark_id);
        assert_eq!(selected["items"][0]["state"], "scheduled");
        let (status, rated) = req(
            &a,
            auth,
            "PUT",
            &format!("{path}/{id}"),
            serde_json::json!({"rating":"good"}),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{rated}");
        let (_, direct) = req(&a, auth, "POST", path, line(" 犬 ")).await;
        let (_, bird) = req(&a, auth, "POST", path, line("鳥")).await;
        let url = format!("{path}/{}/targets", bird["id"].as_str().unwrap());
        let (_, other) = req(&a, auth, "POST", &url, target).await;
        for saved in [&direct, &other["items"][0]] {
            assert_eq!(saved["id"], id);
            assert_eq!(saved["dueAtMs"], rated["dueAtMs"]);
            assert_eq!(saved["schedule"], rated["schedule"]);
        }
        let mut b = line("犬");
        b["kind"] = "bookmark".into();
        let (_, kept) = req(&a, auth, "POST", path, b).await;
        assert_eq!(kept["id"], bookmark_id);
        if legacy {
            let url = format!("{path}/later-legacy-dog/targets");
            let same = serde_json::json!({
                "targets": [{"quote":"犬","focus":"犬"}]
            });
            let (status, saved) = req(&a, auth, "POST", &url, same).await;
            assert_eq!(status, StatusCode::OK, "{saved}");
            assert_eq!(saved["items"][0]["id"], id);
            assert_eq!(saved["items"][0]["schedule"], rated["schedule"]);
        }
        let total = if legacy { 5 } else { 4 };
        assert_eq!(store.watch_review_list("a").await.unwrap().len(), total);
    }
}
