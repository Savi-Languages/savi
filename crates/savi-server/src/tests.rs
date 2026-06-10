//! Route tests over `tower::oneshot` — no sockets, no TLS (TLS binding is
//! the shell's concern). A fake whitespace analyzer registered as "xx"
//! keeps the default loop independent of the embedded JA dictionary; the
//! production JaAnalyzer path is covered by savi-core's ja-gated tests.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use http_body_util::BodyExt;
use tower::ServiceExt;

use savi_core::analyzer::{AnalyzedToken, Analyzer};
use savi_core::store::EventStore;
use savi_core::vocab::{Bucket, WordEvent};

use super::*;

const TOKEN: &str = "test-token";

struct FakeAnalyzer;

impl Analyzer for FakeAnalyzer {
    fn lang(&self) -> &'static str {
        "xx"
    }

    fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
        text.split_whitespace()
            .map(|w| AnalyzedToken {
                surface: w.into(),
                lemma: w.into(),
                pos: if w.starts_with("noise_") { "記号".into() } else { "名詞".into() },
                pos_sub: "一般".into(),
                reading: Some(format!("yomi-{w}")),
            })
            .collect()
    }
}

struct TestEnv {
    state: Arc<AppState>,
    _library: tempfile::TempDir,
}

fn test_env() -> TestEnv {
    let library = tempfile::tempdir().unwrap();
    let config = ServerConfig {
        library_dir: library.path().to_path_buf(),
        db_path: library.path().join("savi.db"),
        token: TOKEN.into(),
        default_lang: "xx".into(),
        anki_url: "http://127.0.0.1:1".into(), // nothing listens — upstream errors only
    };
    let store = EventStore::open(&config.db_path).unwrap();
    let mut analyzers: HashMap<String, Arc<dyn Analyzer>> = HashMap::new();
    analyzers.insert("xx".into(), Arc::new(FakeAnalyzer));
    let state = Arc::new(AppState { store: Mutex::new(store), analyzers, config });
    TestEnv { state, _library: library }
}

fn write_sidecar(env: &TestEnv, id: &str, lang: Option<&str>, lines: &[(usize, &str, i64, i64)]) {
    let lines_json: Vec<serde_json::Value> = lines
        .iter()
        .map(|(index, text, start, end)| {
            serde_json::json!({
                "index": index, "text": text,
                "startMs": start, "endMs": end, "sourceStartMs": start
            })
        })
        .collect();
    let sidecar = serde_json::json!({
        "title": id, "source": null, "lang": lang,
        "spans": [], "lines": lines_json
    });
    std::fs::write(
        env.state.sidecar_path(id),
        serde_json::to_string_pretty(&sidecar).unwrap(),
    )
    .unwrap();
}

async fn send(env: &TestEnv, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let res = build_router(env.state.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    };
    (status, value)
}

fn get(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .body(Body::empty())
        .unwrap()
}

fn post_json(uri: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

// ── Auth ─────────────────────────────────────────────────────────────────

#[tokio::test]
async fn auth_rejects_missing_and_wrong_tokens() {
    let env = test_env();

    let bare = Request::builder().uri("/api/health").body(Body::empty()).unwrap();
    let (status, _) = send(&env, bare).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let wrong = Request::builder()
        .uri("/api/health")
        .header(header::AUTHORIZATION, "Bearer nope")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, wrong).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn auth_accepts_header_and_query_token() {
    let env = test_env();

    let (status, body) = send(&env, get("/api/health")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    let query = Request::builder()
        .uri(format!("/api/health?token={TOKEN}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, query).await;
    assert_eq!(status, StatusCode::OK);
}

// ── Episodes ─────────────────────────────────────────────────────────────

#[tokio::test]
async fn episodes_lists_library_with_metadata() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola mundo", 0, 1500), (1, "adios", 2000, 3000)]);
    write_sidecar(&env, "ep2", None, &[(0, "solo", 0, 900)]);

    let (status, body) = send(&env, get("/api/episodes")).await;
    assert_eq!(status, StatusCode::OK);
    let eps = body["episodes"].as_array().unwrap();
    assert_eq!(eps.len(), 2);
    assert_eq!(eps[0]["id"], "ep1");
    assert_eq!(eps[0]["lineCount"], 2);
    assert_eq!(eps[0]["durationMs"], 3000);
    assert_eq!(eps[1]["lang"], serde_json::Value::Null);
}

#[tokio::test]
async fn get_episode_returns_sidecar_and_404s_unknown() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola", 0, 1000)]);

    let (status, body) = send(&env, get("/api/episodes/ep1")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lines"][0]["text"], "hola");

    let (status, _) = send(&env, get("/api/episodes/nope")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn audio_serves_ranges() {
    let env = test_env();
    std::fs::write(env.state.audio_path("ep1"), b"0123456789").unwrap();

    let (status, _) = send(&env, get("/api/episodes/ep1/audio")).await;
    assert_eq!(status, StatusCode::OK);

    let ranged = Request::builder()
        .uri("/api/episodes/ep1/audio")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::RANGE, "bytes=0-3")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone()).oneshot(ranged).await.unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"0123");
}

// ── Events ───────────────────────────────────────────────────────────────

#[tokio::test]
async fn heard_writes_exposures_for_all_reportable_lemmas() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "mokuhi noise_wa keigo", 0, 2000)]);

    let (status, body) = send(
        &env,
        post_json(
            "/api/events/heard",
            serde_json::json!({ "episodeId": "ep1", "lineId": 0, "mediaTimeMs": 500 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lemmas"], 2); // noise_wa filtered by the analyzer

    let store = env.state.store.lock().unwrap();
    assert_eq!(store.count_word_events("xx", "mokuhi").unwrap(), 1);
    assert_eq!(store.count_word_events("xx", "keigo").unwrap(), 1);
    assert_eq!(store.count_word_events("xx", "noise_wa").unwrap(), 0);
}

#[tokio::test]
async fn heard_404s_unknown_line() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola", 0, 1000)]);

    let (status, _) = send(
        &env,
        post_json("/api/events/heard", serde_json::json!({ "episodeId": "ep1", "lineId": 9 })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn flag_skips_known_lemmas_and_reports_the_rest() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "shitteru shiranai", 0, 2000)]);
    {
        let store = env.state.store.lock().unwrap();
        store.insert_word_event(&WordEvent::marked_known("xx", "shitteru")).unwrap();
    }

    let (status, body) = send(
        &env,
        post_json("/api/events/flag", serde_json::json!({ "episodeId": "ep1", "lineId": 0 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let flagged = body["flagged"].as_array().unwrap();
    assert_eq!(flagged.len(), 1);
    assert_eq!(flagged[0]["lemma"], "shiranai");
    assert_eq!(flagged[0]["reading"], "yomi-shiranai");

    let store = env.state.store.lock().unwrap();
    assert_eq!(store.bucket_of("xx", "shiranai").unwrap(), Some(Bucket::WordBox));
    assert_eq!(store.bucket_of("xx", "shitteru").unwrap(), Some(Bucket::Known));
}

#[tokio::test]
async fn mark_known_makes_lemma_invisible_to_synthesis() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "wakaru shiranai", 0, 2000)]);

    let (status, body) = send(
        &env,
        post_json("/api/words/mark-known", serde_json::json!({ "lang": "xx", "lemma": "wakaru" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    let (status, body) = send(&env, get("/api/episodes/ep1/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["knownTokens"], 1);
    let new_lemmas: Vec<&str> =
        body["new"].as_array().unwrap().iter().map(|e| e["lemma"].as_str().unwrap()).collect();
    assert_eq!(new_lemmas, vec!["shiranai"]);
}

#[tokio::test]
async fn synthesis_uses_default_lang_when_sidecar_has_none() {
    let env = test_env();
    write_sidecar(&env, "ep1", None, &[(0, "kotoba", 0, 1000)]);

    let (status, body) = send(&env, get("/api/episodes/ep1/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lang"], "xx");
}

// ── Ingest (real ffmpeg) ─────────────────────────────────────────────────

fn ffmpeg_available() -> bool {
    std::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[tokio::test]
async fn ingest_condenses_and_registers_episode() {
    if !ffmpeg_available() {
        eprintln!("skipping ingest test: ffmpeg not on PATH");
        return;
    }
    let env = test_env();
    let work = tempfile::tempdir().unwrap();

    let audio = work.path().join("source.wav");
    let status = std::process::Command::new("ffmpeg")
        .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=10", "-y"])
        .arg(&audio)
        .output()
        .unwrap();
    assert!(status.status.success());

    let srt = work.path().join("ep.srt");
    std::fs::write(
        &srt,
        "1\n00:00:01,000 --> 00:00:02,500\nhola mundo\n\n2\n00:00:05,000 --> 00:00:06,000\nadios amigo\n",
    )
    .unwrap();

    let (status, body) = send(
        &env,
        post_json(
            "/api/ingest",
            serde_json::json!({
                "episodeId": "ep-test",
                "subtitlePath": srt,
                "audioPath": audio,
                "title": "Test Episode",
                "lang": "xx"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["totalLines"], 2);

    // Sidecar metadata patched + episode listed.
    let (_, listing) = send(&env, get("/api/episodes")).await;
    let eps = listing["episodes"].as_array().unwrap();
    assert_eq!(eps.len(), 1);
    assert_eq!(eps[0]["title"], "Test Episode");
    assert_eq!(eps[0]["lang"], "xx");
    assert!(env.state.audio_path("ep-test").exists());

    // And the loop closes: synthesis works on the ingested episode.
    let (status, report) = send(&env, get("/api/episodes/ep-test/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(report["new"].as_array().unwrap().len(), 4); // hola mundo adios amigo
}

#[tokio::test]
async fn words_report_exposes_graduation_candidacy() {
    let env = test_env();
    {
        let store = env.state.store.lock().unwrap();
        // Heard on 5 distinct days → word box + graduation candidate.
        for day in 0..5i64 {
            let mut ev = WordEvent::heard("xx", "ganbaru", None);
            ev.occurred_at_ms = day * 86_400_000;
            store.insert_word_event(&ev).unwrap();
        }
    }

    let (status, body) = send(&env, get("/api/words/xx/report")).await;
    assert_eq!(status, StatusCode::OK);
    let entry = &body["wordBox"].as_array().unwrap()[0];
    assert_eq!(entry["lemma"], "ganbaru");
    assert_eq!(entry["exposureDays"], 5);
    assert_eq!(entry["graduationCandidate"], true);
}

// ── Static player serving ────────────────────────────────────────────────

#[tokio::test]
async fn static_spa_serves_unauthenticated_with_index_fallback() {
    let env = test_env();
    let static_dir = tempfile::tempdir().unwrap();
    std::fs::write(static_dir.path().join("index.html"), "<html>savi</html>").unwrap();

    let app = build_app(env.state.clone(), Some(static_dir.path().to_path_buf()));

    // Shell loads with no token…
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // …including SPA route fallback to index.html…
    let res = app
        .clone()
        .oneshot(Request::builder().uri("/episodes/ep1").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // …while the API stays tokened.
    let res = app
        .oneshot(Request::builder().uri("/api/episodes").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

// ── Anki (no live Anki: upstream error mapping only) ─────────────────────

#[tokio::test]
async fn anki_routes_map_connection_failure_to_bad_gateway() {
    let env = test_env();

    let (status, _) = send(&env, get("/api/anki/decks")).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);

    let (status, _) = send(
        &env,
        post_json(
            "/api/anki/import",
            serde_json::json!({ "lang": "xx", "deck": "Mining", "wordField": "Word" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}
