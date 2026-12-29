use super::fixtures::{ffmpeg_available, test_env, TestEnv, TOKEN};
use super::*;

#[tokio::test]
async fn static_spa_serves_unauthenticated_with_index_fallback() {
    let env = test_env();
    let static_dir = tempfile::tempdir().unwrap();
    std::fs::write(static_dir.path().join("index.html"), "<html>savi</html>")
        .unwrap();

    let app =
        build_app(env.state.clone(), Some(static_dir.path().to_path_buf()));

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
        .oneshot(
            Request::builder()
                .uri("/episodes/ep1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // …while the API stays tokened.
    let res = app
        .oneshot(
            Request::builder()
                .uri("/v2/episodes")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

// ── Recap reel ───────────────────────────────────────────────────────────

async fn post_fragment(env: &TestEnv, bytes: Vec<u8>) -> (StatusCode, Vec<u8>) {
    let req = Request::builder()
        .method("POST")
        .uri("/v2/audio/fragment")
        .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
        .header(header::CONTENT_TYPE, "audio/mp4")
        .body(Body::from(bytes))
        .unwrap();
    let res = build_router(env.state.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    (
        status,
        res.into_body().collect().await.unwrap().to_bytes().to_vec(),
    )
}

// The webview calls this route with its OWN fetch (the Tauri HTTP plugin
// sends a body as a JSON array of numbers, which froze it on a whole
// episode), so this route alone answers CORS — for the webview's origins only.

/// Already indexed, so the route returns it untouched: no ffmpeg needed.
const INDEXED_MP4: &[u8] = b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\
    \x00\x00\x00\x08sidx\x00\x00\x00\x08moof";

async fn fragment_request(
    env: &TestEnv,
    method: &str,
    origin: &str,
    token: Option<&str>,
) -> axum::response::Response {
    let mut req = Request::builder()
        .method(method)
        .uri("/v2/audio/fragment")
        .header(header::ORIGIN, origin);
    if method == "OPTIONS" {
        req = req
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .header(
                header::ACCESS_CONTROL_REQUEST_HEADERS,
                "authorization,content-type",
            );
    } else {
        req = req.header(header::CONTENT_TYPE, "audio/mp4");
    }
    if let Some(t) = token {
        req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let body = if method == "POST" {
        Body::from(INDEXED_MP4.to_vec())
    } else {
        Body::empty()
    };
    build_router(env.state.clone())
        .oneshot(req.body(body).unwrap())
        .await
        .unwrap()
}

fn allowed_origin(res: &axum::response::Response) -> Option<String> {
    res.headers()
        .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
        .map(|v| v.to_str().unwrap().to_string())
}

#[tokio::test]
async fn audio_fragment_answers_the_webviews_preflight_without_a_token() {
    // A preflight carries no token. Behind auth it was refused before CORS
    // could answer it, and the webview's fetch failed before sending a byte.
    let env = test_env();
    for origin in crate::WEBVIEW_ORIGINS {
        let res = fragment_request(&env, "OPTIONS", origin, None).await;
        assert!(res.status().is_success(), "{origin}: {}", res.status());
        assert_eq!(allowed_origin(&res).as_deref(), Some(origin));
    }
}

#[tokio::test]
async fn audio_fragment_grants_no_other_origin() {
    // Any web page in a browser on this machine can reach localhost. CORS is
    // what stops it reading the response, so it must name only the webview.
    let env = test_env();
    for origin in ["https://evil.example", "http://localhost:5173", "null"] {
        let pre = fragment_request(&env, "OPTIONS", origin, None).await;
        assert_eq!(allowed_origin(&pre), None, "{origin} preflight");
        let post = fragment_request(&env, "POST", origin, Some(TOKEN)).await;
        assert_eq!(allowed_origin(&post), None, "{origin} response");
    }
}

#[tokio::test]
async fn audio_fragment_still_requires_the_token_from_the_webview() {
    // CORS is not auth: an allowed origin without the token is still refused.
    let env = test_env();
    let res = fragment_request(&env, "POST", "tauri://localhost", None).await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    let res =
        fragment_request(&env, "POST", "tauri://localhost", Some(TOKEN)).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(allowed_origin(&res).as_deref(), Some("tauri://localhost"));
    let body = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&body[..], INDEXED_MP4, "indexed input comes back untouched");
}

#[tokio::test]
async fn cors_stays_off_every_other_route() {
    // Only the route that carries whole episodes needed it.
    let env = test_env();
    let req = Request::builder()
        .method("OPTIONS")
        .uri("/v2/episodes")
        .header(header::ORIGIN, "tauri://localhost")
        .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone()).oneshot(req).await.unwrap();
    assert_eq!(allowed_origin(&res), None);
}

#[tokio::test]
async fn audio_fragment_indexes_old_fragmented_input_and_keeps_indexed_input() {
    if !ffmpeg_available() {
        eprintln!("skipping audio_fragment route test: ffmpeg not on PATH");
        return;
    }
    let env = test_env();
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("old.m4a");
    let status = crate::proc::tool("ffmpeg")
        .args([
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=f=440:d=6",
        ])
        .args([
            "-c:a",
            "aac",
            "-movflags",
            "+cmaf",
            "-frag_duration",
            "2000000",
        ])
        .arg(&old)
        .status()
        .unwrap();
    assert!(status.success());
    let old_bytes = std::fs::read(&old).unwrap();
    assert!(
        condense::is_fragmented_mp4(&old_bytes)
            && !condense::is_indexed_fragmented_mp4(&old_bytes)
    );

    // The pre-0.76.6 format is no longer "already done": it gains the index.
    let (status, indexed) = post_fragment(&env, old_bytes.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(condense::is_indexed_fragmented_mp4(&indexed));

    // The current format comes back byte-for-byte: retries stay free.
    let (status, again) = post_fragment(&env, indexed.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again, indexed);
}
