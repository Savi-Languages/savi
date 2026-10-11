//! Only a disposable local database: never uses DATABASE_URL or a production
//! .env.
#![cfg(feature = "postgres")]

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use savi_cloud::{
    auth::Auth,
    build_router,
    store::{PgStore, Store},
    AppState,
};
use savi_core::{analyzer::AnalyzerRegistry, encounter::TokenEncounter};
use std::sync::Arc;
use tower::ServiceExt;

fn app(store: Arc<PgStore>) -> axum::Router {
    build_router(Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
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

async fn post(
    app: &axum::Router,
    user: &str,
    payload: serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/v2/events/heard-once")
                .header("authorization", format!("Bearer dev:{user}"))
                .header("content-type", "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
#[ignore = "requires explicit disposable loopback PostgreSQL"]
async fn receipts_are_atomic_durable_account_scoped_and_server_only() {
    let raw = std::env::var("SAVI_HEARD_TEST_DATABASE_URL").expect(
        "SAVI_HEARD_TEST_DATABASE_URL must name the disposable local \
             receipt database",
    );
    let url = url::Url::parse(&raw).unwrap();
    assert!(matches!(url.scheme(), "postgres" | "postgresql"));
    assert_eq!(url.host_str(), Some("127.0.0.1"));
    assert!(
        url.port().is_some()
            && url.query().is_none()
            && url.fragment().is_none()
    );
    assert_eq!(
        url.path(),
        "/savi_heard_qa",
        "Refuse shared/production database"
    );
    let store = Arc::new(PgStore::connect(&raw).await.unwrap());
    store.migrate().await.unwrap();
    store.migrate().await.unwrap(); // Migration is repeat-safe.
    let user = format!("qa-{}", uuid::Uuid::new_v4());
    let router = app(store.clone());
    let at = savi_core::event::now_ms();
    let payload = serde_json::json!({
        "eventId":"same-listen",
        "lang":"es",
        "text":"gato gato",
        "occurredAtMs":at
    });
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..8 {
        let (r, u, p) = (router.clone(), user.clone(), payload.clone());
        tasks.spawn(async move { post(&r, &u, p).await });
    }
    while let Some(result) = tasks.join_next().await {
        let (status, body) = result.unwrap();
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body,
            serde_json::json!({"lemmas":2,"eventId":"same-listen"})
        );
    }
    let first_rows = store.streams(&user, "es").await.unwrap().0;
    assert_eq!(
        first_rows.len(),
        2,
        "Concurrent retries must not create extra token rows"
    );
    let reopened = Arc::new(PgStore::connect(&raw).await.unwrap());
    assert_eq!(
        post(&app(reopened.clone()), &user, payload.clone()).await.0,
        StatusCode::OK
    );
    assert_eq!(reopened.streams(&user, "es").await.unwrap().0, first_rows);
    let other_user = format!("{user}-other");
    assert_eq!(
        post(&router, &other_user, payload.clone()).await.0,
        StatusCode::OK
    );
    assert_eq!(store.streams(&other_user, "es").await.unwrap().0.len(), 2);
    let mut next = payload.clone();
    next["eventId"] = serde_json::json!("new-listen");
    assert_eq!(post(&router, &user, next).await.0, StatusCode::OK);
    assert_eq!(store.streams(&user, "es").await.unwrap().0.len(), 4);
    let mut changed = payload;
    changed["text"] = serde_json::json!("perro");
    assert_eq!(post(&router, &user, changed).await.0, StatusCode::CONFLICT);

    // Concurrent differing payloads: exactly one wins, the other conflicts.
    let a = serde_json::json!({
        "eventId":"collision",
        "lang":"es",
        "text":"gato",
        "occurredAtMs":at
    });
    let b = serde_json::json!({
        "eventId":"collision",
        "lang":"es",
        "text":"perro",
        "occurredAtMs":at
    });
    let (a, b) = tokio::join!(post(&router, &user, a), post(&router, &user, b));
    assert!(
        (a.0 == StatusCode::OK && b.0 == StatusCode::CONFLICT)
            || (b.0 == StatusCode::OK && a.0 == StatusCode::CONFLICT)
    );
    assert_eq!(store.streams(&user, "es").await.unwrap().0.len(), 5);

    let hash = "a".repeat(64);
    let token = || TokenEncounter::new("es", "gato", Some("qa".into()));
    let (_, stored) = store
        .ingest_heard_once(&user, "analyzer-drift", &hash, vec![token()])
        .await
        .unwrap();
    assert_eq!(stored, 1);
    // The exact request was already committed; even a different analyzer's
    // longer fan-out cannot add encounters or change the cached result.
    let (receipt, stored) = reopened
        .ingest_heard_once(
            &user,
            "analyzer-drift",
            &hash,
            vec![token(), token()],
        )
        .await
        .unwrap();
    assert_eq!((receipt.lemmas, stored), (1, 0));
    store
        .ingest_heard_once(&user, "empty", &hash, vec![])
        .await
        .unwrap();
    let (receipt, stored) = reopened
        .ingest_heard_once(&user, "empty", &hash, vec![token()])
        .await
        .unwrap();
    assert_eq!((receipt.lemmas, stored), (0, 0));

    let before = store.streams(&user, "es").await.unwrap().0.len();
    // NUL is valid in a Rust string but invalid in PostgreSQL TEXT. Fail the
    // encounter insert AFTER claiming the receipt, then retry the same ID.
    let invalid = TokenEncounter::new("es", "invalid\0text", None);
    assert!(store
        .ingest_heard_once(&user, "rollback", &hash, vec![token(), invalid])
        .await
        .is_err());
    assert!(store
        .heard_receipt(&user, "rollback")
        .await
        .unwrap()
        .is_none());
    assert_eq!(store.streams(&user, "es").await.unwrap().0.len(), before);
    let (_, stored) = store
        .ingest_heard_once(&user, "rollback", &hash, vec![token()])
        .await
        .unwrap();
    assert_eq!(stored, 1);

    // A directly connected non-owner cannot inspect another user's receipts,
    // even if hosted default privileges were to grant it SELECT/INSERT.
    let pool = sqlx::PgPool::connect(&raw).await.unwrap();
    let role = format!("receipt_probe_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE ROLE {role} NOLOGIN"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(&format!(
        "GRANT SELECT, INSERT ON heard_event_receipts TO {role}"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let mut connection = pool.acquire().await.unwrap();
    sqlx::query(&format!("SET ROLE {role}"))
        .execute(&mut *connection)
        .await
        .unwrap();
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM heard_event_receipts")
            .fetch_one(&mut *connection)
            .await
            .unwrap();
    assert_eq!(count, 0);
    assert!(sqlx::query(
        "INSERT INTO heard_event_receipts VALUES ('x','x',$1,0,0)"
    )
    .bind(&hash)
    .execute(&mut *connection)
    .await
    .is_err());
    sqlx::query("RESET ROLE")
        .execute(&mut *connection)
        .await
        .unwrap();

    // Existing event-test cleanup must not leave receipts that falsely suppress
    // the next fixture's inserts. It must also leave other accounts untouched.
    store.purge_user_events_and_projection(&user).await.unwrap();
    assert!(store
        .heard_receipt(&user, "same-listen")
        .await
        .unwrap()
        .is_none());
    assert!(store.streams(&user, "es").await.unwrap().0.is_empty());
    assert_eq!(store.streams(&other_user, "es").await.unwrap().0.len(), 2);
    assert_eq!(
        post(
            &router,
            &user,
            serde_json::json!({"eventId":"same-listen",
        "lang":"es",
        "text":"gato gato",
        "occurredAtMs":at})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(store.streams(&user, "es").await.unwrap().0.len(), 2);
    // Expiry removes bookkeeping only. The HTTP age gate still prevents an
    // original request being replayed after its receipt has been collected.
    let before_tokens = store.streams(&user, "es").await.unwrap().0;
    let expired_at = savi_core::event::now_ms() - 91 * 86_400_000;
    sqlx::query(
        "INSERT INTO \
     heard_event_receipts(user_id,event_id,request_hash,lemmas,created_at_ms)
        SELECT $1, 'expired-' || n::text, $2, 0, $3 FROM \
         generate_series(1,1001) n",
    )
    .bind(&user)
    .bind(&hash)
    .bind(expired_at)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        store
            .prune_heard_receipts(savi_core::event::now_ms())
            .await
            .unwrap(),
        1000
    );
    assert_eq!(
        store
            .prune_heard_receipts(savi_core::event::now_ms())
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        store
            .prune_heard_receipts(savi_core::event::now_ms())
            .await
            .unwrap(),
        0
    );
    assert!(store
        .heard_receipt(&user, "same-listen")
        .await
        .unwrap()
        .is_some());
    assert_eq!(store.streams(&user, "es").await.unwrap().0, before_tokens);
    let (expired_status, expired_body) = post(
        &router,
        &user,
        serde_json::json!({"eventId":"expired-1",
        "lang":"es",
        "text":"gato",
    "occurredAtMs":expired_at}),
    )
    .await;
    assert_eq!(expired_status, StatusCode::OK);
    assert_eq!(expired_body["expired"], true);
    assert_eq!(expired_body["lemmas"], 0);
    assert_eq!(store.streams(&user, "es").await.unwrap().0, before_tokens);
    drop(connection);
    sqlx::query(&format!("DROP OWNED BY {role}"))
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(&format!("DROP ROLE {role}"))
        .execute(&pool)
        .await
        .unwrap();
}
