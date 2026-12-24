use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use savi_cloud::{auth::Auth, build_router, store::InMemoryStore, AppState};
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

fn app() -> axum::Router {
    app_with_store(Arc::new(InMemoryStore::default()))
}
fn app_with_store(store: Arc<dyn savi_cloud::store::Store>) -> axum::Router {
    build_router(Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: savi_core::analyzer::AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    }))
}

#[cfg(feature = "postgres")]
#[tokio::test]
#[ignore = "requires isolated SAVI_CACHE_TEST_DATABASE_URL"]
async fn postgres_cutover_and_explicit_refresh_across_independent_pools() {
    use savi_cloud::store::{PgStore, Store};
    let url = std::env::var("SAVI_CACHE_TEST_DATABASE_URL")
        .expect("isolated test database required");
    let parsed = url::Url::parse(&url).unwrap();
    assert!(matches!(parsed.scheme(), "postgres" | "postgresql"));
    assert_eq!(parsed.host_str(), Some("127.0.0.1"));
    assert!(
        parsed.port().is_some()
            && parsed.query().is_none()
            && parsed.fragment().is_none()
    );
    assert!(
        matches!(parsed.path(), "/savi_cache_qa" | "/savi_heard_qa"),
        "Refuse shared/production database"
    );
    let first = Arc::new(PgStore::connect_for_tests(&url).await.unwrap());
    first.migrate().await.unwrap();
    let second = Arc::new(PgStore::connect_for_tests(&url).await.unwrap());
    let user = format!("cache-test-{}", uuid::Uuid::new_v4());
    let reader = app_with_store(first.clone());
    let writer = app_with_store(second);
    let snapshot = json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"猫",
        "method":"fixture",
        "intervalDays":30,
        "suspended":false,
    "reviewed":true}]});
    first
        .watch_context_put(&user, "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let (_, before) = call(
        &reader,
        &user,
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "terms":[{"lemma":"猫","surface":"猫","reportable":true},
    {"lemma":"食べる","surface":"食べる","reportable":true}]}),
    )
    .await;
    assert_eq!(before["labels"][0]["status"], "known");
    assert_eq!(
        call(
            &writer,
            &user,
            "PUT",
            "/v2/watch-review/baseline",
            json!({"records":[{"id":"eat",
        "forms":["食べる"],
        "meaning":"eat",
        "source":"confirmed",
        "points":[]}]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let request = json!({
        "lang":"ja",
        "termsKey":before["termsKey"],
        "previous":before["revision"]
    });
    let (_, after) = call(
        &reader,
        &user,
        "POST",
        "/v2/study/coverage",
        request.clone(),
    )
    .await;
    assert_eq!(after["labels"][0]["status"], "no_evidence", "{after}");
    assert_eq!(after["labels"][1]["status"], "known", "{after}");
    let action =
        savi_core::encounter::LearningAction::flagged("ja", "食べる", None);
    assert_eq!(
        call(
            &writer,
            &user,
            "POST",
            "/v2/events",
            json!({"actions":[action]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let mut fresh = request;
    fresh["previous"] = after["revision"].clone();
    fresh["fresh"] = json!(true);
    let (_, corrected) =
        call(&reader, &user, "POST", "/v2/study/coverage", fresh).await;
    assert_eq!(corrected["labels"][1]["bucket"], "word_box", "{corrected}");
}
async fn call(
    app: &axum::Router,
    user: &str,
    method: &str,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json");
    if !user.is_empty() {
        req = req.header("authorization", format!("Bearer dev:{user}"));
    }
    let r = app
        .clone()
        .oneshot(req.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = r.status();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}
const ID: &str = "7d831788-0a18-4fd4-9c89-c2e2aa382789";
fn book() -> Value {
    json!({"id":ID,
        "title":"夜の本",
        "author":"Fixture",
        "lang":"ja",
        "sentences":[{"text":"猫が歩く。",
        "startMs":0,
        "endMs":1500,
    "words":[{"text":"猫","reading":"ねこ","startMs":0,"endMs":500}]}]})
}

#[tokio::test]
async fn reading_roundtrip_idempotency_isolation_and_optimistic_progress() {
    let app = app();
    let path = format!("/v2/reading/{ID}");
    assert_eq!(
        call(&app, "", "GET", "/v2/reading", Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, saved) = call(&app, "a", "POST", "/v2/reading", book()).await;
    assert_eq!(status, StatusCode::CREATED, "{saved}");
    assert_eq!(saved["version"], 1);
    assert_eq!(
        call(&app, "a", "POST", "/v2/reading", book()).await.0,
        StatusCode::OK
    );
    let mut changed = book();
    changed["title"] = json!("different");
    assert_eq!(
        call(&app, "a", "POST", "/v2/reading", changed).await.0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        call(&app, "b", "GET", &path, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        call(&app, "b", "GET", "/v2/reading", Value::Null).await.1["books"],
        json!([])
    );
    let state = json!({"expectedVersion":1,
        "progress":{"sentence":0,
        "audioMs":800,
        "finished":false,
        "archived":false,
        "bookmarks":[0],
    "audioFileId":null}});
    let (status, updated) = call(&app, "a", "PUT", &path, state.clone()).await;
    assert_eq!(status, StatusCode::OK, "{updated}");
    assert_eq!(updated["version"], 2);
    assert_eq!(
        call(&app, "a", "PUT", &path, state).await.0,
        StatusCode::CONFLICT
    );
    let (_, got) = call(&app, "a", "GET", &path, Value::Null).await;
    assert_eq!(got["progress"]["audioMs"], 800);
    assert_eq!(
        got["document"]["sentences"][0]["words"][0]["reading"],
        "ねこ"
    );
    let list = call(&app, "a", "GET", "/v2/reading", Value::Null).await.1;
    assert!(list["books"][0].get("sentences").is_none());
    assert!(list["books"][0].get("document").is_none());
}

#[tokio::test]
async fn partial_saves_preserve_bookmarks_audio_and_reading_state() {
    let app = app();
    let mut doc = book();
    doc["sentences"]
        .as_array_mut()
        .unwrap()
        .push(json!({"text":"次の文。"}));
    let route = format!("/v2/reading/{ID}");
    let user = "resume";
    assert_eq!(
        call(&app, user, "POST", "/v2/reading", doc).await.0,
        StatusCode::CREATED
    );
    let initial = json!({"sentence":1,"audioMs":800,"bookmarks":[1],
        "audioFileId":"drive_file","finished":true,"archived":true,
        "startedAtMs":10,"lastReadAtMs":20});
    fn update(version: i64, progress: Value) -> Value {
        json!({"expectedVersion":version,"progress":progress})
    }
    let (status, _) =
        call(&app, user, "PUT", &route, update(1, initial.clone())).await;
    assert_eq!(status, StatusCode::OK);
    let (status, saved) = call(
        &app,
        user,
        "PUT",
        &route,
        update(2, json!({"audioMs":900,"lastReadAtMs":null})),
    )
    .await;
    let mut expected = initial;
    expected["audioMs"] = json!(900);
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["progress"], expected);
    let clear = json!({"bookmarks":[],"audioFileId":null,
        "archived":false,"finished":false,"sentence":0,"audioMs":0});
    let (status, saved) =
        call(&app, user, "PUT", &route, update(3, clear.clone())).await;
    assert_eq!(status, StatusCode::OK);
    for (key, value) in clear.as_object().unwrap() {
        assert_eq!(&saved["progress"][key], value);
    }
    assert_eq!(saved["progress"]["startedAtMs"], 10);
    assert_eq!(saved["progress"]["lastReadAtMs"], 20);
}

#[tokio::test]
async fn invalid_updates_leave_the_record_and_its_version_intact() {
    let app = app();
    let user = "invalid-progress";
    let path = format!("/v2/reading/{ID}");
    let (_, initial) = call(&app, user, "POST", "/v2/reading", book()).await;
    for change in [
        json!({}),
        json!({"misspelledBookmarks":[]}),
        json!({"sentence":null}),
        json!({"archived":"no"}),
        json!({"bookmarks":[1]}),
        json!({"audioMs":-1}),
    ] {
        let (status, _) = call(
            &app,
            user,
            "PUT",
            &path,
            json!({"expectedVersion":1,"progress":change}),
        )
        .await;
        assert!(status.is_client_error(), "{change}: {status}");
        let (_, after) = call(&app, user, "GET", &path, Value::Null).await;
        assert_eq!(after, initial);
    }
}

#[tokio::test]
async fn a_short_excerpt_preserves_the_original_subtitle_cue_number() {
    let app = app();
    for (index, expected) in [
        (50_001_u64, StatusCode::CREATED),
        (9_007_199_254_740_991, StatusCode::CREATED),
        (9_007_199_254_740_992, StatusCode::BAD_REQUEST),
    ] {
        let mut doc = book();
        doc["sentences"][0]["sourceCue"] =
            json!({"index":index,"startMs":100,"endMs":300});
        let user = format!("excerpt-{index}");
        let (status, body) =
            call(&app, &user, "POST", "/v2/reading", doc).await;
        assert_eq!(status, expected, "{body}");
        if status.is_success() {
            let path = format!("/v2/reading/{ID}");
            let (_, got) = call(&app, &user, "GET", &path, Value::Null).await;
            assert_eq!(
                got["document"]["sentences"][0]["sourceCue"]["index"],
                index
            );
        }
    }
}

#[tokio::test]
async fn evidence_pages_and_previews_preserve_unicode_passages() {
    let app = app();
    let user = "unicode";
    let path = format!("/v2/reading/{ID}");
    let preview = "猫🌙".repeat(120);
    let text = format!("{preview}、雨です。");
    let mut doc = book();
    doc["sentences"] = json!([{"text":"序章。"},{"text":text}]);
    assert_eq!(
        call(&app, user, "POST", "/v2/reading", doc).await.0,
        StatusCode::CREATED
    );
    let (status, _) = call(
        &app,
        user,
        "PUT",
        &path,
        json!({"expectedVersion":1,"progress":{"sentence":1}}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, list) = call(&app, user, "GET", "/v2/reading", Value::Null).await;
    assert_eq!(list["books"][0]["preview"], preview);
    let page = format!("{path}/evidence?offset=1&count=1");
    let (status, result) = call(&app, user, "GET", &page, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let rows = result["sentences"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["index"], 1);
    let reconstructed: String = rows[0]["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .map(|token| token["text"].as_str().unwrap())
        .collect();
    assert_eq!(reconstructed, text);
    for count in [0, 51] {
        let page = format!("{path}/evidence?count={count}");
        assert_eq!(
            call(&app, user, "GET", &page, Value::Null).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    let page = format!("{path}/evidence?offset=2&count=50");
    let (status, result) = call(&app, user, "GET", &page, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(result["sentences"], json!([]));
}

#[tokio::test]
async fn a_multimegabyte_transcript_syncs_with_a_small_library_summary() {
    let app = app();
    let user = "long-transcript";
    let mut doc = book();
    let text = "字".repeat(5_000);
    doc["sentences"] = json!(vec![json!({"text":text}); 150]);
    assert!(doc.to_string().len() > 2 * 1024 * 1024);
    let (status, saved) =
        call(&app, user, "POST", "/v2/reading", doc.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(saved["document"], doc);
    let (_, list) = call(&app, user, "GET", "/v2/reading", Value::Null).await;
    assert_eq!(list["books"][0]["sentenceCount"], 150);
    assert_eq!(list["books"][0]["preview"], "字".repeat(240));
    assert!(list["books"][0].get("sentences").is_none());
    assert!(list["books"][0].get("document").is_none());
}

#[tokio::test]
async fn reading_rejects_invalid_documents_and_progress() {
    let app = app();
    for field in ["title", "lang"] {
        let mut b = book();
        b[field] = json!("");
        assert_eq!(
            call(&app, "a", "POST", "/v2/reading", b).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    for sentences in [
        json!([]),
        json!([{"text":"x","startMs":200,"endMs":100}]),
        json!([{"text":"x","startMs":0}]),
        json!([{
        "text":"x",
        "startMs":0,
        "endMs":100,
        "words":[{"text":"y","startMs":0,"endMs":200}]
        }]),
    ] {
        let mut b = book();
        b["sentences"] = sentences;
        assert_eq!(
            call(&app, "a", "POST", "/v2/reading", b).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    call(&app, "a", "POST", "/v2/reading", book()).await;
    assert_eq!(
        call(
            &app,
            "a",
            "PUT",
            &format!("/v2/reading/{ID}"),
            json!({"expectedVersion":1,"progress":{"sentence":999,"audioMs":0}})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn reading_preserves_and_validates_chapter_boundaries() {
    let app = app();
    let mut b = book();
    b["chapters"] = json!([{"title":"First","sentence":0}]);
    let (status, saved) =
        call(&app, "chapters", "POST", "/v2/reading", b.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(saved["document"]["chapters"], b["chapters"]);
    b["chapters"] = json!([{"title":"Outside","sentence":1}]);
    assert_eq!(
        call(&app, "bad", "POST", "/v2/reading", b).await.0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn reading_evidence_uses_existing_anki_and_never_creates_learning_events()
{
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let app = app_with_store(store.clone());
    let snapshot = json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"猫",
        "method":"fixture",
        "intervalDays":30,
        "suspended":false,
    "reviewed":true}]});
    store
        .watch_context_put("evidence", "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let mut b = book();
    b["sentences"][0]["text"] = json!(
        "猫が 歩く。
"
    );
    assert_eq!(
        call(&app, "evidence", "POST", "/v2/reading", b.clone())
            .await
            .0,
        StatusCode::CREATED
    );
    let (status, result) = call(
        &app,
        "evidence",
        "GET",
        &format!("/v2/reading/{ID}/evidence"),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let tokens = result["sentences"][0]["tokens"].as_array().unwrap();
    assert_eq!(
        tokens
            .iter()
            .map(|t| t["text"].as_str().unwrap())
            .collect::<String>(),
        b["sentences"][0]["text"].as_str().unwrap()
    );
    assert_eq!(
        tokens.iter().find(|t| t["text"] == "猫").unwrap()["status"],
        "known"
    );
    let particle = tokens.iter().find(|t| t["text"] == "が").unwrap();
    assert_eq!(particle["reportable"], false);
    assert!(particle["status"].is_null());
    assert_eq!(
        store.event_watermark("evidence", "ja").await.unwrap().0,
        None
    );
    assert_eq!(
        call(
            &app,
            "other",
            "GET",
            &format!("/v2/reading/{ID}/evidence"),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn episode_reading_provenance_preview_and_old_client_progress() {
    let app = app();
    let mut b = book();
    b["source"] = json!({
        "kind":"episode",
        "episodeKey":"capture:ja",
        "episodeId":"Show/2",
        "captureId":"capture",
        "showKey":"netflix:1",
        "showTitle":"Show",
        "transcriptHash":"a".repeat(64),
        "sidecarHash":"b".repeat(64),
        "audioMd5":null,
        "adapterVersion":1,
        "transcriptScope":"raw-track",
        "audioCoverage":"complete"
    });
    b["sentences"][0]["sourceCue"] =
        json!({"index":302,"startMs":8000,"endMs":9500});
    let (status, r) =
        call(&app, "source", "POST", "/v2/reading", b.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{r}");
    assert_eq!(r["document"]["source"], b["source"]);
    let path = format!("/v2/reading/{ID}");
    let (_, r) = call(
        &app,
        "source",
        "PUT",
        &path,
        json!({
        "expectedVersion":1,
        "progress":{"sentence":0,"startedAtMs":100,"lastReadAtMs":200}
        }),
    )
    .await;
    assert_eq!(r["progress"]["lastReadAtMs"], 200);
    let (status, r) = call(
        &app,
        "source",
        "PUT",
        &path,
        json!({"expectedVersion":2,"progress":{"sentence":0,"audioMs":100}}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(r["progress"]["lastReadAtMs"], 200);
    let (_, list) =
        call(&app, "source", "GET", "/v2/reading", Value::Null).await;
    assert_eq!(
        list["capabilities"],
        json!([
            "episode-reading-v1",
            "device-capture-reading-v1",
            "compact-progress-v1"
        ])
    );
    assert_eq!(list["books"][0]["preview"], "猫が歩く。");
    assert_eq!(list["books"][0]["source"], b["source"]);
    assert_eq!(
        call(&app, "other", "GET", &path, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn device_capture_origin_survives_create_list_get_and_progress() {
    let app = app();
    let mut b = book();
    b["origin"] = json!("device-capture");
    let (status, saved) =
        call(&app, "capture", "POST", "/v2/reading", b.clone()).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(saved["document"]["origin"], b["origin"]);
    let path = format!("/v2/reading/{ID}");
    let (_, saved) = call(
        &app,
        "capture",
        "PUT",
        &path,
        json!({"expectedVersion":1,"progress":{"sentence":0}}),
    )
    .await;
    assert_eq!(saved["document"]["origin"], b["origin"]);
    let (_, list) =
        call(&app, "capture", "GET", "/v2/reading", Value::Null).await;
    assert_eq!(list["books"][0]["origin"], b["origin"]);
    let (_, fetched) = call(&app, "capture", "GET", &path, Value::Null).await;
    assert_eq!(fetched["document"]["origin"], b["origin"]);
    b["origin"] = json!("unknown");
    assert_eq!(
        call(&app, "invalid", "POST", "/v2/reading", b).await.0,
        StatusCode::BAD_REQUEST
    );
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn concurrent_imports_return_one_stable_book_per_account() {
    use savi_cloud::store::PgStore;
    let Ok(url) = std::env::var("READING_TEST_DATABASE_URL") else {
        return;
    };
    let first = PgStore::connect_for_tests(&url).await.unwrap();
    first.migrate().await.unwrap();
    let a = app_with_store(Arc::new(first));
    let b = app_with_store(Arc::new(
        PgStore::connect_for_tests(&url).await.unwrap(),
    ));
    let user = uuid::Uuid::new_v4().to_string();
    let second_user = uuid::Uuid::new_v4().to_string();
    let collection = "/v2/reading";
    let path = format!("{collection}/{ID}");
    let (left, right) = tokio::join!(
        call(&a, &user, "POST", collection, book()),
        call(&b, &user, "POST", collection, book()),
    );
    let mut status = [left.0.as_u16(), right.0.as_u16()];
    status.sort();
    assert_eq!(status, [200, 201]);
    assert_eq!(left.1, right.1);
    let mut other_book = book();
    other_book["title"] = json!("別の本");
    let (left, right) = tokio::join!(
        call(&a, &second_user, "POST", collection, book()),
        call(&b, &second_user, "POST", collection, other_book),
    );
    let mut status = [left.0.as_u16(), right.0.as_u16()];
    status.sort();
    assert_eq!(status, [201, 409]);
    let created = if left.0 == StatusCode::CREATED {
        left.1
    } else {
        right.1
    };
    let (_, got) = call(&a, &second_user, "GET", &path, Value::Null).await;
    assert_eq!(got, created);
    let (_, personal) = call(&b, &user, "GET", &path, Value::Null).await;
    assert_eq!(personal["document"], book());
    for account in [&user, &second_user] {
        let (_, list) = call(&a, account, "GET", collection, Value::Null).await;
        assert_eq!(list["books"].as_array().unwrap().len(), 1);
    }
}

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_reading_preserves_ownership_and_single_winner_progress() {
    use savi_cloud::store::{PgStore, Store};
    let Ok(url) = std::env::var("READING_TEST_DATABASE_URL") else {
        return;
    };
    let a = PgStore::connect_for_tests(&url).await.unwrap();
    a.migrate().await.unwrap();
    let b = PgStore::connect_for_tests(&url).await.unwrap();
    let user = uuid::Uuid::new_v4().to_string();
    let record: savi_cloud::reading::Record = serde_json::from_value(json!({
        "document": book(), "progress": {}, "version": 1, "updatedAtMs": 1
    }))
    .unwrap();
    let (saved, created) =
        a.reading_create(&user, record.clone()).await.unwrap();
    assert!(created);
    assert_eq!(saved.document.title, "夜の本");
    assert!(!b.reading_create(&user, record).await.unwrap().1);
    assert!(a.reading_get("another-user", ID).await.unwrap().is_none());
    let first = savi_cloud::reading::Progress {
        audio_ms: 500,
        ..Default::default()
    };
    let second = savi_cloud::reading::Progress {
        audio_ms: 900,
        ..Default::default()
    };
    let (r1, r2) = tokio::join!(
        a.reading_update(&user, ID, 1, first),
        b.reading_update(&user, ID, 1, second)
    );
    let (r1, r2) = (r1.unwrap(), r2.unwrap());
    assert_eq!(usize::from(r1.is_some()) + usize::from(r2.is_some()), 1);
    let winner = r1.or(r2).unwrap();
    let reread = a.reading_get(&user, ID).await.unwrap().unwrap();
    assert_eq!(reread.version, 2);
    assert_eq!(reread.progress, winner.progress);
    assert_eq!(
        a.reading_list(&user).await.unwrap()[0].progress,
        winner.progress
    );
}

#[tokio::test]
async fn compact_progress_preserves_full_reads_and_partial_edits() {
    let app = app();
    let original = format!("/v2/reading/{ID}");
    let path = format!("{original}?compact=true");
    let mut doc = book();
    doc["sentences"] = json!(vec![json!({"text":"猫".repeat(1500)}); 500]);
    let (status, _) = call(&app, "a", "POST", "/v2/reading", doc).await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = call(&app, "b", "GET", &path, Value::Null).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let update = json!({"expectedVersion":1,
        "progress":{"sentence":1, "bookmarks":[0], "audioMs":800}});
    let (status, data) = call(&app, "a", "PUT", &path, update.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        data.get("document").is_none(),
        "Progress returned the document"
    );
    assert!(data.to_string().len() < 512);
    assert_eq!(data["version"], 2);
    let (_, read) = call(&app, "a", "GET", &path, Value::Null).await;
    assert_eq!(read, data);
    let (status, _) = call(&app, "a", "PUT", &path, update).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let partial = json!({"expectedVersion":2,"progress":{"audioMs":4000}});
    let (_, saved) = call(&app, "a", "PUT", &path, partial).await;
    assert_eq!(saved["version"], 3);
    assert_eq!(saved["progress"]["bookmarks"], json!([0]));
    let (_, full) = call(&app, "a", "GET", &original, Value::Null).await;
    assert_eq!(full["document"]["sentences"].as_array().unwrap().len(), 500);
    assert_eq!(full["progress"], saved["progress"]);
}

#[tokio::test]
async fn savi_cutover_fences_warm_anki_and_coverage_caches_across_instances() {
    use savi_cloud::{review_pipeline::Knowledge, store::Store};
    let store = Arc::new(InMemoryStore::default());
    let app = app_with_store(store.clone());
    let sibling = app_with_store(store.clone());
    let snapshot = json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"猫",
        "method":"fixture",
        "intervalDays":30,
        "suspended":false,
    "reviewed":true}]});
    store
        .watch_context_put("a", "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let terms = json!({"lang":"ja",
        "terms":[{"lemma":"猫","surface":"猫","reportable":true},
    {"lemma":"食べる","surface":"食べない","reportable":true}]});
    let (_, before) =
        call(&app, "a", "POST", "/v2/study/coverage", terms).await;
    assert_eq!(before["labels"][0]["status"], "known");
    assert_eq!(
        call(
            &sibling,
            "a",
            "PUT",
            "/v2/watch-review/baseline",
            json!({"records":[Knowledge{id:"eat".into(),
        forms:vec!["食べる".into()],
        meaning:"eat".into(),
        source:"confirmed".into(),
        points:vec![]}]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (_, after) = call(
        &app,
        "a",
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "termsKey":before["termsKey"],
    "previous":before["revision"]}),
    )
    .await;
    assert_eq!(
        after["labels"][0]["status"], "no_evidence",
        "missing baseline entry must not retain an old Anki label: {after}"
    );
    assert_eq!(
        after["labels"][1]["status"], "known",
        "new baseline must invalidate unchanged event coverage: {after}"
    );
    let (_, same) = call(
        &app,
        "a",
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "termsKey":before["termsKey"],
    "previous":after["revision"]}),
    )
    .await;
    assert!(
        same.get("labels").is_none(),
        "unchanged coverage must return a compact receipt"
    );
    let revision_reads = store.revision_reads();
    let vocabulary_reads = store.vocabulary_snapshot_reads();
    for _ in 0..20 {
        let (_, same) = call(
            &app,
            "a",
            "POST",
            "/v2/study/coverage",
            json!({"lang":"ja",
            "termsKey":before["termsKey"],
        "previous":after["revision"]}),
        )
        .await;
        assert!(same.get("labels").is_none());
    }
    assert_eq!(
        store.revision_reads(),
        revision_reads,
        "observed cutover must not cause per-line revision queries"
    );
    assert_eq!(store.vocabulary_snapshot_reads(), vocabulary_reads);
}

#[tokio::test]
async fn explicit_coverage_refresh_sees_sibling_correction_before_ttl() {
    use savi_cloud::{review_pipeline::Knowledge, store::Store};
    let store = Arc::new(InMemoryStore::default());
    store
        .review_import(
            "a",
            vec![Knowledge {
                id: "eat".into(),
                forms: vec!["食べる".into()],
                meaning: "eat".into(),
                source: "confirmed".into(),
                points: vec![],
            }],
        )
        .await
        .unwrap();
    let app = app_with_store(store.clone());
    let sibling = app_with_store(store.clone());
    let terms = json!({
        "lang":"ja",
        "terms":[{"lemma":"食べる","surface":"食べる","reportable":true}]
    });
    let (_, before) =
        call(&app, "a", "POST", "/v2/study/coverage", terms.clone()).await;
    assert_eq!(before["labels"][0]["bucket"], "known");
    let (_, other) =
        call(&app, "other", "POST", "/v2/study/coverage", terms).await;
    let mut action =
        savi_core::encounter::LearningAction::flagged("ja", "食べる", None);
    action.occurred_at_ms = 1000;
    assert_eq!(
        call(
            &sibling,
            "a",
            "POST",
            "/v2/events",
            json!({"actions":[action]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let request = json!({
        "lang":"ja",
        "termsKey":before["termsKey"],
        "previous":before["revision"]
    });
    let (_, stale) =
        call(&app, "a", "POST", "/v2/study/coverage", request.clone()).await;
    assert!(
        stale.get("labels").is_none(),
        "ordinary sibling reads may retain the bounded cache"
    );
    let mut fresh = request;
    fresh["fresh"] = json!(true);
    let (_, corrected) =
        call(&app, "a", "POST", "/v2/study/coverage", fresh).await;
    assert_eq!(corrected["labels"][0]["bucket"], "word_box", "{corrected}");
    let reads = store.revision_reads();
    let (_, unchanged) = call(
        &app,
        "other",
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "termsKey":other["termsKey"],
    "previous":other["revision"]}),
    )
    .await;
    assert!(unchanged.get("labels").is_none());
    assert_eq!(
        store.revision_reads(),
        reads,
        "refresh must preserve another account's warm revision"
    );

    // A later sibling write is observed by the ordinary five-second TTL even
    // without an explicit refresh. This exercises the real monotonic clock.
    let mut action =
        savi_core::encounter::LearningAction::marked_known("ja", "食べる");
    // Corrections order by event time, then UUID. Keep the fixture's later
    // action strictly later even when both requests complete in one
    // millisecond.
    action.occurred_at_ms = 2000;
    assert_eq!(
        call(
            &sibling,
            "a",
            "POST",
            "/v2/events",
            json!({"actions":[action]})
        )
        .await
        .0,
        StatusCode::OK
    );
    tokio::time::sleep(std::time::Duration::from_millis(5100)).await;
    let (_, expired) = call(
        &app,
        "a",
        "POST",
        "/v2/study/coverage",
        json!({"lang":"ja",
        "termsKey":before["termsKey"],
    "previous":corrected["revision"]}),
    )
    .await;
    assert_eq!(expired["labels"][0]["bucket"], "known", "{expired}");
}

#[tokio::test]
async fn baseline_cutover_refreshes_reading_and_episode_labels() {
    use savi_cloud::store::Store;
    let store = Arc::new(InMemoryStore::default());
    let writer = app_with_store(store.clone());
    let reader = app_with_store(store.clone());
    let episode_reader = app_with_store(store.clone());
    let snapshot = json!({"lang":"ja",
        "observedAtMs":savi_core::event::now_ms(),
        "entries":[{"text":"猫",
        "method":"fixture",
        "intervalDays":30,
        "suspended":false,
    "reviewed":true}]});
    store
        .watch_context_put("a", "anki:ja", &snapshot.to_string())
        .await
        .unwrap();
    let correction =
        savi_core::encounter::LearningAction::marked_known("ja", "犬");
    assert_eq!(
        call(
            &writer,
            "a",
            "POST",
            "/v2/events",
            json!({"actions":[correction]})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert!(
        store.review_revision("a").await.unwrap() > 0,
        "revision zero is not a reliable cutover marker"
    );
    let mut document = book();
    document["sentences"][0]["text"] = json!("猫が食べる。");
    assert_eq!(
        call(&writer, "a", "POST", "/v2/reading", document).await.0,
        StatusCode::CREATED
    );
    let evidence_path = format!("/v2/reading/{ID}/evidence");
    let episode = json!({
        "episodeId":"fixture",
        "lang":"ja",
        "lines":[{"index":0,"text":"猫が食べる。"}]
    });
    let (_, before_reading) =
        call(&reader, "a", "GET", &evidence_path, Value::Null).await;
    let (_, before_episode) = call(
        &episode_reader,
        "a",
        "POST",
        "/v2/study/episode",
        episode.clone(),
    )
    .await;
    for tokens in [
        &before_reading["sentences"][0]["tokens"],
        &before_episode["annotated"]["lines"][0]["tokens"],
    ] {
        assert_eq!(
            tokens
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["text"] == "猫")
                .unwrap()["status"],
            "known"
        );
    }
    assert_eq!(
        call(
            &writer,
            "a",
            "PUT",
            "/v2/watch-review/baseline",
            json!({"records":[{"id":"eat",
        "forms":["食べる"],
        "meaning":"eat",
        "source":"confirmed",
        "points":[]}]})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (_, after_reading) =
        call(&reader, "a", "GET", &evidence_path, Value::Null).await;
    let (_, after_episode) =
        call(&episode_reader, "a", "POST", "/v2/study/episode", episode).await;
    for tokens in [
        &after_reading["sentences"][0]["tokens"],
        &after_episode["annotated"]["lines"][0]["tokens"],
    ] {
        let tokens = tokens.as_array().unwrap();
        assert_eq!(
            tokens.iter().find(|t| t["text"] == "猫").unwrap()["status"],
            "no_evidence"
        );
        assert_eq!(
            tokens.iter().find(|t| t["text"] == "食べる").unwrap()["status"],
            "known"
        );
    }
    let eat = after_episode["annotated"]["lines"][0]["tokens"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["text"] == "食べる")
        .unwrap();
    assert_eq!(
        eat["bucket"], "known",
        "status and bucket must use the same post-cutover projection"
    );
    assert!(!after_episode["annotated"]["lines"][0]["flagLemmas"]
        .as_array()
        .unwrap()
        .contains(&json!("食べる")));
}
