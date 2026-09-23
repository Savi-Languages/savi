use std::sync::Arc;
use axum::{body::Body, http::{Request, StatusCode}};
use http_body_util::BodyExt;
use tower::ServiceExt;
use savi_cloud::{AppState, build_router, auth::Auth, store::InMemoryStore};
use serde_json::{json, Value};

fn app()->axum::Router{app_with_store(Arc::new(InMemoryStore::default()))}
fn app_with_store(store:Arc<InMemoryStore>) -> axum::Router {
    build_router(Arc::new(AppState {
        store, deck_cache: Default::default(),
        distribution_cache: Default::default(), target_locks: Default::default(),
        analyzers: savi_core::analyzer::AnalyzerRegistry::new(), auth: Auth::Dev,
        drive: None, ai: None, posters: None, media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
    }))
}
async fn call(app: &axum::Router, user: &str, method: &str, path: &str, body: Value) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(path).header("content-type", "application/json");
    if !user.is_empty() { req = req.header("authorization", format!("Bearer dev:{user}")); }
    let r = app.clone().oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let status = r.status();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}
const ID: &str = "7d831788-0a18-4fd4-9c89-c2e2aa382789";
fn book() -> Value { json!({"id":ID,"title":"夜の本","author":"Fixture","lang":"ja","sentences":[{"text":"猫が歩く。","startMs":0,"endMs":1500,"words":[{"text":"猫","reading":"ねこ","startMs":0,"endMs":500}]}]}) }

#[tokio::test]
async fn reading_roundtrip_idempotency_isolation_and_optimistic_progress() {
    let app = app(); let path = format!("/v2/reading/{ID}");
    assert_eq!(call(&app,"","GET","/v2/reading",Value::Null).await.0,StatusCode::UNAUTHORIZED);
    let (status, saved) = call(&app,"a","POST","/v2/reading",book()).await;
    assert_eq!(status,StatusCode::CREATED,"{saved}");
    assert_eq!(saved["version"],1);
    assert_eq!(call(&app,"a","POST","/v2/reading",book()).await.0,StatusCode::OK);
    let mut changed=book(); changed["title"]=json!("different");
    assert_eq!(call(&app,"a","POST","/v2/reading",changed).await.0,StatusCode::CONFLICT);
    assert_eq!(call(&app,"b","GET",&path,Value::Null).await.0,StatusCode::NOT_FOUND);
    assert_eq!(call(&app,"b","GET","/v2/reading",Value::Null).await.1["books"],json!([]));
    let state=json!({"expectedVersion":1,"progress":{"sentence":0,"audioMs":800,"finished":false,"archived":false,"bookmarks":[0],"audioFileId":null}});
    let (status, updated)=call(&app,"a","PUT",&path,state.clone()).await;
    assert_eq!(status,StatusCode::OK,"{updated}"); assert_eq!(updated["version"],2);
    assert_eq!(call(&app,"a","PUT",&path,state).await.0,StatusCode::CONFLICT);
    let (_, got)=call(&app,"a","GET",&path,Value::Null).await;
    assert_eq!(got["progress"]["audioMs"],800);
    assert_eq!(got["document"]["sentences"][0]["words"][0]["reading"],"ねこ");
    let list=call(&app,"a","GET","/v2/reading",Value::Null).await.1;
    assert!(list["books"][0].get("sentences").is_none());
    assert!(list["books"][0].get("document").is_none());
}

#[tokio::test]
async fn reading_rejects_invalid_documents_and_progress() {
    let app=app();
    for field in ["title","lang"] {
        let mut b=book(); b[field]=json!("");
        assert_eq!(call(&app,"a","POST","/v2/reading",b).await.0,StatusCode::BAD_REQUEST);
    }
    for sentences in [json!([]),json!([{"text":"x","startMs":200,"endMs":100}]),json!([{"text":"x","startMs":0}]),json!([{"text":"x","startMs":0,"endMs":100,"words":[{"text":"y","startMs":0,"endMs":200}]}])] {
        let mut b=book(); b["sentences"]=sentences;
        assert_eq!(call(&app,"a","POST","/v2/reading",b).await.0,StatusCode::BAD_REQUEST);
    }
    call(&app,"a","POST","/v2/reading",book()).await;
    assert_eq!(call(&app,"a","PUT",&format!("/v2/reading/{ID}"),json!({"expectedVersion":1,"progress":{"sentence":999,"audioMs":0}})).await.0,StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn reading_preserves_and_validates_chapter_boundaries() {
 let app=app();let mut b=book();b["chapters"]=json!([{"title":"First","sentence":0}]);
 let (status,saved)=call(&app,"chapters","POST","/v2/reading",b.clone()).await;assert_eq!(status,StatusCode::CREATED);assert_eq!(saved["document"]["chapters"],b["chapters"]);
 b["chapters"]=json!([{"title":"Outside","sentence":1}]);assert_eq!(call(&app,"bad","POST","/v2/reading",b).await.0,StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn reading_evidence_uses_existing_anki_and_never_creates_learning_events(){
 use savi_cloud::store::Store;
 let store=Arc::new(InMemoryStore::default());let app=app_with_store(store.clone());
 let snapshot=json!({"lang":"ja","observedAtMs":savi_core::event::now_ms(),"entries":[{"text":"猫","method":"fixture","intervalDays":30,"suspended":false,"reviewed":true}]});
 store.watch_context_put("evidence","anki:ja",&snapshot.to_string()).await.unwrap();
 let mut b=book();b["sentences"][0]["text"]=json!("猫が 歩く。
");
 assert_eq!(call(&app,"evidence","POST","/v2/reading",b.clone()).await.0,StatusCode::CREATED);
 let (status,result)=call(&app,"evidence","GET",&format!("/v2/reading/{ID}/evidence"),Value::Null).await;assert_eq!(status,StatusCode::OK,"{result}");
 let tokens=result["sentences"][0]["tokens"].as_array().unwrap();assert_eq!(tokens.iter().map(|t|t["text"].as_str().unwrap()).collect::<String>(),b["sentences"][0]["text"].as_str().unwrap());assert_eq!(tokens.iter().find(|t|t["text"]=="猫").unwrap()["status"],"known");
 assert_eq!(store.event_watermark("evidence","ja").await.unwrap().0,None);
 assert_eq!(call(&app,"other","GET",&format!("/v2/reading/{ID}/evidence"),Value::Null).await.0,StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn episode_reading_provenance_preview_and_old_client_progress() {
    let app = app();
    let b = episode_book();
    let (status, r) = call(&app, "source", "POST", "/v2/reading", b.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{r}");
    assert_eq!(r["document"]["source"], b["source"]);
    let path = format!("/v2/reading/{ID}");
    let (_, r) = call(
        &app,
        "source",
        "PUT",
        &path,
        json!({"expectedVersion":1,"progress":{"sentence":0,"startedAtMs":100,"lastReadAtMs":200}}),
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
    let (_, list) = call(&app, "source", "GET", "/v2/reading", Value::Null).await;
    assert_eq!(list["capabilities"], json!(["episode-reading-v1"]));
    assert_eq!(list["books"][0]["preview"], "猫が歩く。");
    assert_eq!(list["books"][0]["source"], b["source"]);
    assert_eq!(
        call(&app, "other", "GET", &path, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
}

fn episode_book() -> Value {
    let mut b = book();
    b["source"] = json!({"kind":"episode","episodeKey":"capture:ja","episodeId":"Show/2","captureId":"capture","showKey":"netflix:1","showTitle":"Show","transcriptHash":"a".repeat(64),"sidecarHash":"b".repeat(64),"audioMd5":null,"adapterVersion":1,"transcriptScope":"raw-track","audioCoverage":"complete"});
    b["sentences"][0]["sourceCue"] = json!({"index":302,"startMs":8000,"endMs":9500});
    b
}

#[tokio::test]
async fn episode_reading_rejects_invalid_metadata_and_stale_or_invalid_progress() {
    let app = app();
    for (field, value) in [
        ("kind", json!("remote")),
        ("adapterVersion", json!(2)),
        ("transcriptHash", json!("invalid")),
        ("audioMd5", json!("invalid")),
        ("showKey", json!("")),
        ("episodeKey", json!("x".repeat(2049))),
        ("transcriptScope", json!("invented")),
        ("audioCoverage", json!("invented")),
    ] {
        let mut b = episode_book();
        b["source"][field] = value;
        assert_eq!(
            call(&app, "source", "POST", "/v2/reading", b).await.0,
            StatusCode::BAD_REQUEST,
            "{field}"
        );
    }
    for cue in [
        json!({"index":50001,"startMs":0,"endMs":1}),
        json!({"index":0,"startMs":100,"endMs":50}),
    ] {
        let mut b = episode_book();
        b["sentences"][0]["sourceCue"] = cue;
        assert_eq!(
            call(&app, "source", "POST", "/v2/reading", b).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    let b = episode_book();
    assert_eq!(
        call(&app, "source", "POST", "/v2/reading", b.clone())
            .await
            .0,
        StatusCode::CREATED
    );
    assert_eq!(
        call(&app, "source", "POST", "/v2/reading", b.clone())
            .await
            .0,
        StatusCode::OK
    );
    let mut changed = b;
    changed["source"]["showTitle"] = json!("Different");
    assert_eq!(
        call(&app, "source", "POST", "/v2/reading", changed).await.0,
        StatusCode::CONFLICT
    );
    let path = format!("/v2/reading/{ID}");
    for field in ["startedAtMs", "lastReadAtMs"] {
        for value in [-1i64, 9007199254740992] {
            let mut progress = json!({"sentence":0});
            progress[field] = json!(value);
            assert_eq!(
                call(
                    &app,
                    "source",
                    "PUT",
                    &path,
                    json!({"expectedVersion":1,"progress":progress})
                )
                .await
                .0,
                StatusCode::BAD_REQUEST
            );
        }
    }
    assert_eq!(
        call(
            &app,
            "source",
            "PUT",
            &path,
            json!({"expectedVersion":1,"progress":{"audioMs":100,"lastReadAtMs":200}})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        call(
            &app,
            "source",
            "PUT",
            &path,
            json!({"expectedVersion":1,"progress":{"audioMs":0}})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let (_, saved) = call(&app, "source", "GET", &path, Value::Null).await;
    assert_eq!(saved["progress"]["audioMs"], 100);
    assert_eq!(saved["progress"]["lastReadAtMs"], 200);
    assert_eq!(
        call(
            &app,
            "other",
            "PUT",
            &path,
            json!({"expectedVersion":2,"progress":{}})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn episode_reading_accepts_omitted_optional_source_fields() {
    let app = app();
    let mut b = episode_book();
    b["source"].as_object_mut().unwrap().remove("captureId");
    b["source"].as_object_mut().unwrap().remove("audioMd5");
    let (status, record) = call(&app, "optional", "POST", "/v2/reading", b).await;
    assert_eq!(status, StatusCode::CREATED, "{record}");
    assert!(record["document"]["source"]["captureId"].is_null());
    assert!(record["document"]["source"]["audioMd5"].is_null());
}
