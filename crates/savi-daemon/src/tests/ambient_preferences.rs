use super::fixtures::{post_json, send, test_env};
use super::*;

#[tokio::test]
async fn ambient_langs_can_be_narrowed_to_the_studied_language() {
    // The daemon holds no cloud credential, so it cannot read `targetLanguage`
    // itself; the webview pushes it here. Config seeds a permissive default,
    // and this call narrows it.
    let env = test_env();
    assert!(env.state.ambient_lang_allowed("es"), "seeded from config");
    assert!(env.state.ambient_lang_allowed("ja"));

    let (status, body) = send(
        &env,
        post_json(
            "/v2/config/ambient-langs",
            serde_json::json!({ "langs": ["fr"] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["langs"], serde_json::json!(["fr"]));

    assert!(env.state.ambient_lang_allowed("fr"));
    assert!(
        !env.state.ambient_lang_allowed("es"),
        "narrowing must actually drop the rest"
    );
    assert!(!env.state.ambient_lang_allowed("ja"));
}

#[tokio::test]
async fn ambient_langs_are_normalized_to_base_subtags() {
    // `fr-CA` and `FR` both mean French. The ambient pipeline compares against
    // `normalize_lang(detected)`, so anything stored uncanonicalized would
    // never match and would silently disable capture for that language.
    let env = test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/config/ambient-langs",
            serde_json::json!({ "langs": ["fr-CA", "  DE  ", "fr", ""] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["langs"],
        serde_json::json!(["fr", "de"]),
        "deduped, lowercased, trimmed"
    );
    assert!(env.state.ambient_lang_allowed("fr"));
    assert!(env.state.ambient_lang_allowed("de"));
}

#[tokio::test]
async fn an_empty_ambient_lang_list_is_rejected_and_keeps_the_previous_scope() {
    // "record nothing" is ambient capture turned off, not a language scope.
    // Applying it from a client bug would look exactly like the tap breaking,
    // so it 400s and the previous value survives — the same contract
    // `POST /v2/auth/trust` keeps for a malformed JWKS.
    let env = test_env();
    send(
        &env,
        post_json(
            "/v2/config/ambient-langs",
            serde_json::json!({ "langs": ["ja"] }),
        ),
    )
    .await;

    for bad in [serde_json::json!([]), serde_json::json!(["", "   "])] {
        let (status, _) = send(
            &env,
            post_json(
                "/v2/config/ambient-langs",
                serde_json::json!({ "langs": bad }),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad:?}");
        assert!(
            env.state.ambient_lang_allowed("ja"),
            "previous scope must survive: {bad:?}"
        );
    }
}

#[tokio::test]
async fn ambient_langs_requires_auth() {
    let env = test_env();
    let unauthed = Request::builder()
        .method("POST")
        .uri("/v2/config/ambient-langs")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({ "langs": ["fr"] }).to_string(),
        ))
        .unwrap();
    let (status, _) = send(&env, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

// ── Auth ─────────────────────────────────────────────────────────────────

#[tokio::test]
async fn self_audio_route_holds_and_releases_ambient() {
    // The webview is the only thing that knows the reviewer is speaking (Web
    // Speech never touches the daemon), so it says so explicitly and keeps
    // saying so every few seconds while the sound lasts.
    let env = test_env();

    let (status, _) = send(
        &env,
        post_json(
            "/v2/ambient/self-audio",
            serde_json::json!({ "playing": true }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(env.state.ambient_should_skip(
        "com.spotify.client",
        crate::tap::ProcessOwner::Other
    ));

    let (status, _) = send(
        &env,
        post_json(
            "/v2/ambient/self-audio",
            serde_json::json!({ "playing": false }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!env.state.ambient_should_skip(
        "com.spotify.client",
        crate::tap::ProcessOwner::Other
    ));
}
