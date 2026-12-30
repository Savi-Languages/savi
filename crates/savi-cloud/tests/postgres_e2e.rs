//! Full-stack LIVE test: the real router + real Supabase-JWT verification +
//! real Postgres, end to end. Mints a JWT with the project's actual JWT secret
//! and drives the actual HTTP routes against the real database — the exact
//! path a deployed client takes.
//!
//! Skipped unless BOTH `DATABASE_URL` and `SUPABASE_JWT_URL` are set:
//!   set -a && . crates/savi-cloud/.env && set +a cargo test -p savi-cloud
//!   --features postgres --test postgres_e2e -- --nocapture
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
    let claims = Claims {
        sub: sub.into(),
        aud: "authenticated".into(),
        exp: 9_999_999_999,
    };
    encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .unwrap()
}

async fn send(
    app: &axum::Router,
    req: Request<Body>,
) -> (StatusCode, serde_json::Value) {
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
    let (Ok(url), Ok(secret)) = (
        std::env::var("DATABASE_URL"),
        std::env::var("SUPABASE_JWT_URL"),
    ) else {
        eprintln!("DATABASE_URL / SUPABASE_JWT_URL unset — skipping live e2e");
        return;
    };
    if url.is_empty() || secret.is_empty() {
        eprintln!("DATABASE_URL / SUPABASE_JWT_URL empty — skipping live e2e");
        return;
    }

    let store = Arc::new(PgStore::connect(&url).await.unwrap());
    store.migrate().await.unwrap();
    let state = Arc::new(AppState {
        store: store.clone(),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Supabase {
            secret: secret.clone(),
            audience: "authenticated".into(),
        },
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    let app = build_router(state);

    // Unique user per run so the shared DB doesn't accumulate cross-run state.
    let user = format!("e2e-{}", uuid::Uuid::new_v4());
    let jwt = mint(&secret, &user);

    // No token → 401 (real verification rejects the missing header).
    let (status, _) = send(
        &app,
        Request::builder()
            .uri("/v2/words/ja/report")
            .body(Body::empty())
            .unwrap(),
    )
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
            {"id": e1,
                 "lang":"ja",
                "surface":"黙秘",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs":1,
                "createdAtMs":1},
            {"id": e2,
                 "lang":"ja",
                "surface":"黙秘",
                "reading":null,
                "pos":null,
                "source":null,
                "occurredAtMs":2,
                "createdAtMs":2}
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

    // Leave the shared database as we found it. Keyed on the EXACT id this run
    // generated — never a prefix — so no real account can be reached.
    //
    // Only on success: a failing assert panics before this line, deliberately
    // leaving the rows behind for inspection.
    store.purge_user_events_and_projection(&user).await.unwrap();
}
/// The engagement stats read against REAL Postgres (SV-26).
///
/// This path has no other coverage: the store-side `GROUP BY` lives only in
/// `PgStore`, which needs a database, so the default in-memory suite exercises
/// the Rust reference implementation instead and never touches the SQL. That
/// gap already let a compile error (`ActivityKind::from_wire`) and a
/// truncate-vs-floor bucketing bug reach commits.
///
/// It asserts the two properties the SQL can plausibly get wrong on its own:
/// that grouping preserves the totals, and that `source` survives the grain so
/// per-app reclassification still has something to key on.
#[tokio::test]
async fn live_engagement_grouping_preserves_totals() {
    let (Ok(url), Ok(secret)) = (
        std::env::var("DATABASE_URL"),
        std::env::var("SUPABASE_JWT_URL"),
    ) else {
        eprintln!(
            "DATABASE_URL / SUPABASE_JWT_URL unset — skipping live \
             engagement e2e"
        );
        return;
    };
    if url.is_empty() || secret.is_empty() {
        eprintln!(
            "DATABASE_URL / SUPABASE_JWT_URL empty — skipping live \
             engagement e2e"
        );
        return;
    }

    let store = Arc::new(PgStore::connect(&url).await.unwrap());
    store.migrate().await.unwrap();
    let state = Arc::new(AppState {
        store: store.clone(),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Supabase {
            secret: secret.clone(),
            audience: "authenticated".into(),
        },
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    let app = build_router(state);

    let user = format!("e2e-eng-{}", uuid::Uuid::new_v4());
    let jwt = mint(&secret, &user);
    let auth = format!("Bearer {jwt}");

    // A 15-minute bucket boundary, so the grouping arithmetic is unambiguous.
    const T0: i64 = 1_753_189_200_000;
    const BUCKET_MS: i64 = 900_000;

    // THREE sessions that must collapse to TWO rows: the first two share a
    // bucket AND a source; the third shares the bucket but not the source, so
    // merging them would destroy the per-app axis.
    let sessions = serde_json::json!({
        "sessions": [
            {"id": uuid::Uuid::new_v4().to_string(),
                 "kind":"watch",
                "lang":"es",
                "source":"watch:ep1",
             "engagedMs": 60_000, "startedAtMs": T0, "endedAtMs": T0 + 60_000,
             "tzOffsetMin": -180, "createdAtMs": T0},
            {"id": uuid::Uuid::new_v4().to_string(),
                 "kind":"watch",
                "lang":"es",
                "source":"watch:ep1",
             "engagedMs": 30_000,
                  "startedAtMs": T0 + 120_000,
                  "endedAtMs": T0 + 150_000,
             "tzOffsetMin": -180, "createdAtMs": T0},
            {"id": uuid::Uuid::new_v4().to_string(),
                 "kind":"watch",
                "lang":"es",
                "source":"watch:ep2",
             "engagedMs": 15_000,
                  "startedAtMs": T0 + 180_000,
                  "endedAtMs": T0 + 195_000,
             "tzOffsetMin": -180, "createdAtMs": T0}
        ]
    });
    let (status, body) = send(
        &app,
        Request::builder()
            .method("POST")
            .uri("/v2/events")
            .header(header::AUTHORIZATION, &auth)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(sessions.to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "ingest failed: {body}");

    let uri = format!(
        "/v2/stats/engagement?fromMs={}&toMs={}&bucketMs={BUCKET_MS}",
        T0,
        T0 + BUCKET_MS
    );
    let (status, report) = send(
        &app,
        Request::builder()
            .uri(&uri)
            .header(header::AUTHORIZATION, &auth)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "stats read failed: {report}");

    // Totals survive the grouping: 60s + 30s + 15s all landed.
    assert_eq!(
        report["totals"]["watchMs"], 105_000,
        "SUM over the group must equal the raw total: {report}"
    );

    // One bucket, one kind — the two same-source sessions merged.
    let buckets = report["buckets"].as_array().unwrap();
    assert_eq!(
        buckets.len(),
        1,
        "same bucket + kind must collapse to one row: {report}"
    );
    assert_eq!(
        buckets[0]["bucketStartMs"], T0,
        "floored to the bucket start: {report}"
    );
    assert_eq!(buckets[0]["engagedMs"], 105_000);

    // `source` survived the grain — the per-app reclassification the stats read
    // performs at READ time has nothing to key on otherwise.
    let sources: Vec<&str> = report["topSources"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["source"].as_str())
        .collect();
    assert!(sources.contains(&"watch:ep1"), "topSources: {report}");
    assert!(
        sources.contains(&"watch:ep2"),
        "two apps in one bucket must stay separable: {report}"
    );

    // Leave the shared database as we found it. Keyed on the EXACT id this run
    // generated — never a prefix — so no real account can be reached.
    //
    // Only on success: a failing assert panics before this line, deliberately
    // leaving the rows behind for inspection.
    store.purge_user_events_and_projection(&user).await.unwrap();
}
/// The normalized `lemma_state` round trip against REAL Postgres (SV-26).
///
/// Migration 0015 replaced the JSONB columns with five child tables, so a fold
/// is now decomposed on write and stitched back on read. That is the riskiest
/// code in the cache and the in-memory suite cannot reach any of it — it stores
/// `LemmaRow` directly and never touches SQL.
///
/// The assertion that matters: a SECOND instance over the same database, with
/// an empty in-process cache, must answer identically to the one that folded —
/// and must do it by RESTORING, not by replaying the log.
#[tokio::test]
async fn live_lemma_state_round_trips_through_postgres() {
    let (Ok(url), Ok(secret)) = (
        std::env::var("DATABASE_URL"),
        std::env::var("SUPABASE_JWT_URL"),
    ) else {
        eprintln!(
            "DATABASE_URL / SUPABASE_JWT_URL unset — skipping live \
             lemma_state e2e"
        );
        return;
    };
    if url.is_empty() || secret.is_empty() {
        eprintln!(
            "DATABASE_URL / SUPABASE_JWT_URL empty — skipping live \
             lemma_state e2e"
        );
        return;
    }

    let store = Arc::new(PgStore::connect(&url).await.unwrap());
    store.migrate().await.unwrap();
    let build = || {
        let state = Arc::new(AppState {
            store: store.clone(),
            deck_cache: Default::default(),
            reading_evidence_cache: Default::default(),
            coverage_cache: Default::default(),
            distribution_cache: Default::default(),
            target_locks: Default::default(),
            analyzers: AnalyzerRegistry::new(),
            auth: Auth::Supabase {
                secret: secret.clone(),
                audience: "authenticated".into(),
            },
            drive: None,
            ai: None,
            posters: None,
            media: None,
            subs: std::sync::Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
            objects: None,
            stt: None,
            seal_key: None,
        });
        (build_router(state.clone()), state)
    };

    let user = format!("e2e-lemma-{}", uuid::Uuid::new_v4());
    let jwt = mint(&secret, &user);
    let auth = format!("Bearer {jwt}");
    const T0: i64 = 1_753_189_200_000;

    // Spanish, so the real analyzer lemmatizes: two encounters of a
    // conjugation (exercising forms + exposure days) and a graded review
    // (exercising the sense state and the review-day set).
    let batch = serde_json::json!({
        "encounters": [
            {"id": uuid::Uuid::new_v4().to_string(),
                 "lang":"es",
                "surface":"sabía",
                "reading":null,
             "pos":null,
                 "source":"episode:1:line:2",
                 "encounterContext":"glossed",
                 "gloss":"knew",
             "occurredAtMs": T0, "createdAtMs": T0},
            {"id": uuid::Uuid::new_v4().to_string(),
                 "lang":"es",
                "surface":"sabes",
                "reading":null,
             "pos":null,
                 "source":"episode:1:line:9",
                 "occurredAtMs": T0 + 86_400_000,
             "createdAtMs": T0 + 86_400_000}
        ],
        "actions": [
            {"id": uuid::Uuid::new_v4().to_string(),
                 "kind":"flagged",
                "lang":"es",
                "lemma":"nube",
             "pos":null,"source":null,"intervalDays":null,
             "occurredAtMs": T0 + 1000, "createdAtMs": T0 + 1000}
        ]
    });

    let (warm_app, warm_state) = build();
    let (status, body) = send(
        &warm_app,
        Request::builder()
            .method("POST")
            .uri("/v2/events")
            .header(header::AUTHORIZATION, &auth)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(batch.to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "ingest failed: {body}");

    let read = |app: axum::Router, auth: String| async move {
        send(
            &app,
            Request::builder()
                .uri("/v2/words/es/list?limit=50")
                .header(header::AUTHORIZATION, auth)
                .body(Body::empty())
                .unwrap(),
        )
        .await
    };

    // Fold + persist.
    let (status, warm) = read(warm_app, auth.clone()).await;
    assert_eq!(status, StatusCode::OK, "warm read failed: {warm}");
    assert!(
        warm["total"].as_u64().unwrap() > 0,
        "fixture produced no words: {warm}"
    );

    // A NEW instance over the SAME database: empty cache, rows on disk.
    let (cold_app, cold_state) = build();
    let (status, cold) = read(cold_app, auth).await;
    assert_eq!(status, StatusCode::OK, "cold read failed: {cold}");

    // The HTTP handler scores each response at its own generatedAt. Compare
    // the complete persisted inputs before checking the stable page fields.
    let snapshot = |state: &AppState| {
        let p = state.deck_cache.get_stale(&user, "es").unwrap();
        let rows = savi_cloud::lemma_state::slice(&p.deck, &p.aggs);
        assert_eq!(rows.len(), 2);
        serde_json::to_value(rows).unwrap()
    };
    assert_eq!(snapshot(&cold_state), snapshot(&warm_state));
    assert_eq!(stable_word_page(cold), stable_word_page(warm));
    assert_eq!(
        cold_state.deck_cache.full_folds(&user, "es"),
        0,
        "the cold instance must RESTORE from lemma_state, not replay the log"
    );

    // Leave the shared database as we found it. Keyed on the EXACT id this run
    // generated — never a prefix — so no real account can be reached.
    //
    // Only on success: a failing assert panics before this line, deliberately
    // leaving the rows behind for inspection.
    store.purge_user_events_and_projection(&user).await.unwrap();
}

fn stable_word_page(mut page: serde_json::Value) -> serde_json::Value {
    let generated =
        page.as_object_mut().unwrap().remove("generatedAt").unwrap();
    assert!(generated.as_i64().unwrap() > 0);
    for row in page["words"].as_array_mut().unwrap() {
        let row = row.as_object_mut().unwrap();
        let scored = row["stability"].is_number();
        for field in [
            "proficiency",
            "retrievability",
            "urgency",
            "comprehensionGain",
        ] {
            let value = row.remove(field).unwrap();
            if field != "proficiency" && !scored {
                assert!(value.is_null(), "{field}");
                continue;
            }
            let score = value.as_f64().unwrap();
            assert!(score.is_finite(), "{field}");
            if matches!(field, "proficiency" | "retrievability") {
                assert!((0.0..=1.0).contains(&score), "{field}");
            }
        }
    }
    page
}
