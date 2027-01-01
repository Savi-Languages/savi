use super::fixtures::{app, get, get_as, send};
use super::*;
use serde_json::json;

const KEY: &str = "offlineMix1_1234567890abcdef12345678";

fn save(key: &str, value: &str, version: i64, at: i64) -> Request<Body> {
    Request::builder()
        .method("PUT")
        .uri(format!("/v2/settings/{key}/if-version"))
        .header(header::AUTHORIZATION, "Bearer dev:leon")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({
                "value": value,
                "updatedAtMs": at,
                "expectedVersion": version,
            })
            .to_string(),
        ))
        .unwrap()
}

#[tokio::test]
async fn only_one_offline_mix_save_wins_each_confirmation() {
    let app = app();
    for expected in [0, 1] {
        let (left, right) = tokio::join!(
            send(&app, save(KEY, "first-device", expected, 100)),
            send(&app, save(KEY, "second-device", expected, 100)),
        );
        let (winner, loser) = if left.0 == StatusCode::OK {
            (left, right)
        } else {
            (right, left)
        };
        assert_eq!(winner.0, StatusCode::OK);
        assert_eq!(winner.1["version"], expected + 1);
        assert_eq!(loser.0, StatusCode::CONFLICT);
        let (status, body) = send(&app, get("/v2/settings")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["settings"][KEY], winner.1);
    }
    for (version, time) in [(0, 500), (1, 500), (2, 50)] {
        let denied = send(&app, save(KEY, "late", version, time)).await;
        assert_eq!(denied.0, StatusCode::CONFLICT);
    }
    let (_, other) = send(&app, get_as("/v2/settings", "other")).await;
    assert!(other["settings"].get(KEY).is_none());
    let mut anonymous = save(KEY, "missing auth", 2, 150);
    anonymous.headers_mut().remove(header::AUTHORIZATION);
    assert_eq!(send(&app, anonymous).await.0, StatusCode::UNAUTHORIZED);
    let (_, final_row) = send(&app, get("/v2/settings")).await;
    assert_eq!(final_row["settings"][KEY]["version"], 2);
}

#[tokio::test]
async fn offline_mix_saves_respect_settings_limits() {
    let app = app();
    for invalid in [
        save("audioSync", "data", 0, 1),
        save(KEY, "", 0, 1),
        save(KEY, "data", -1, 1),
        save(KEY, &"x".repeat(16383), 0, 1),
    ] {
        assert_eq!(send(&app, invalid).await.0, StatusCode::BAD_REQUEST);
    }
    let limit = "x".repeat(16382);
    let (status, row) = send(&app, save(KEY, &limit, 0, 1)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row["value"], limit);
}
