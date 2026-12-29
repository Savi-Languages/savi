use super::fixtures::{app, send};
use super::*;

#[tokio::test]
async fn read_endpoints_require_auth() {
    let res = app()
        .oneshot(
            Request::builder()
                .uri("/v2/words/ja/report")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn info_reports_version_and_build_stamp_without_auth() {
    let app = app();
    let req = Request::builder()
        .uri("/v2/info")
        .body(Body::empty())
        .unwrap();
    let (status, json) = send(&app, req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json["service"], "savi-cloud");
    assert_eq!(json["version"], env!("CARGO_PKG_VERSION"));
    // Build stamps always present (fall back to "unknown", never empty).
    assert!(!json["gitSha"].as_str().unwrap().is_empty());
    assert!(!json["builtAt"].as_str().unwrap().is_empty());
}

// ── Engaged learning time (SV-21) ───────────────────────────────────────────
