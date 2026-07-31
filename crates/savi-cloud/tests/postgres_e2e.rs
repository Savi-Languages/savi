//! Full-stack LIVE test: the real router + real Supabase-JWT verification +
//! real Postgres, end to end. Mints a JWT with the project's actual JWT secret
//! and drives the actual HTTP routes against the real database — the exact
//! path a deployed client takes.
//!
//! Skipped unless BOTH `DATABASE_URL` and `SUPABASE_JWT_URL` are set:
//!   set -a && . crates/savi-cloud/.env && set +a
//!   cargo test -p savi-cloud --features postgres --test postgres_e2e -- --nocapture
#![cfg(feature = "postgres")]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use tower::ServiceExt;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::store::PgStore;
use savi_cloud::{build_router, AppState};

#[derive(serde::Serialize)]
struct Claims {
    sub: String,
    aud: String,
    exp: usize,
}

/// Mint a Supabase-shaped HS256 token (sub + aud=authenticated) with the real
/// project secret — exactly what Supabase Auth would issue after sign-in.
fn mint(secret: &str, sub: &str) -> String {
    let claims = Claims { sub: sub.into(), aud: "authenticated".into(), exp: 9_999_999_999 };
    encode(&Header::new(Algorithm::HS256), &claims, &EncodingKey::from_secret(secret.as_bytes()))
        .unwrap()
}

async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let json = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, json)
}

#[tokio::test]
async fn live_auth_and_postgres_roundtrip() {
    let (Ok(url), Ok(secret)) =
        (std::env::var("DATABASE_URL"), std::env::var("SUPABASE_JWT_URL"))
    else {
        eprintln!("DATABASE_URL / SUPABASE_JWT_URL unset — skipping live e2e");
        return;
    };
    if url.is_empty() || secret.is_empty() {
        eprintln!("DATABASE_URL / SUPABASE_JWT_URL empty — skipping live e2e");
        return;
    }

    let store = PgStore::connect(&url).await.unwrap();
    store.migrate().await.unwrap();
    let state = Arc::new(AppState {
        store: Arc::new(store),
        deck_cache: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Supabase { secret: secret.clone(), audience: "authenticated".into() },
        drive: None,
        ai: None,
        posters: None,
        shows: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
    });
    let app = build_router(state);

    // Unique user per run so the shared DB doesn't accumulate cross-run state.
    let user = format!("e2e-{}", uuid::Uuid::new_v4());
    let jwt = mint(&secret, &user);

    // No token → 401 (real verification rejects the missing header).
    let (status, _) =
        send(&app, Request::builder().uri("/v2/words/ja/report").body(Body::empty()).unwrap())
            .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // A garbage token → 401 (signature check against the real secret).
    let (status, _) = send(
        &app,
        Request::builder()
            .uri("/v2/words/ja/report")
            .header(header::AUTHORIZATION, "Bearer not.a.jwt")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Ingest 黙秘 ×2 with a REAL signed JWT.
    let e1 = uuid::Uuid::new_v4().to_string();
    let e2 = uuid::Uuid::new_v4().to_string();
    let batch = serde_json::json!({
        "encounters": [
            {"id": e1, "lang":"ja","surface":"黙秘","reading":null,"pos":null,"source":null,"occurredAtMs":1,"createdAtMs":1},
            {"id": e2, "lang":"ja","surface":"黙秘","reading":null,"pos":null,"source":null,"occurredAtMs":2,"createdAtMs":2}
        ],
        "actions": []
    });
    let (status, push) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/v2/events")
            .header(header::AUTHORIZATION, format!("Bearer {jwt}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(batch.to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "push body: {push}");
    assert_eq!(push["stored"], 2);

    // The report — projected IN THE CLOUD from real Postgres — shows 黙秘 in the
    // word box (2 exposures), proving auth + ingest + Level-2 + Postgres.
    let (status, report) = send(
        &app,
        Request::builder()
            .uri("/v2/words/ja/report")
            .header(header::AUTHORIZATION, format!("Bearer {jwt}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "report body: {report}");
    let box_lemmas: Vec<&str> = report["wordBox"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["lemma"].as_str())
        .collect();
    assert!(box_lemmas.contains(&"黙秘"), "report: {report}");
}
