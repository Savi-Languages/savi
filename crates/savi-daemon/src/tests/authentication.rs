use super::fixtures::{
    get, get_jwt, get_split, post_json, post_json_split, provision_owner, send,
    test_env, TOKEN,
};
use super::*;

#[tokio::test]
async fn auth_rejects_missing_and_wrong_tokens() {
    let env = test_env();

    let bare = Request::builder()
        .uri("/v2/health")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, bare).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let wrong = Request::builder()
        .uri("/v2/health")
        .header(header::AUTHORIZATION, "Bearer nope")
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, wrong).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn auth_trust_provisions_owner_jwt_auth() {
    let env = test_env();
    let owner_jwt = auth_jwt::test_keys::token("owner-sub");

    // Before provisioning: only the LAN token works.
    let (status, _) = send(&env, get_jwt("/v2/health", &owner_jwt)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Provision trust — authenticated by the LAN token (post_json carries it).
    let (status, body) = send(
        &env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": "owner-sub" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["keys"], 1);

    // The owner's JWT now authenticates — /v2/health included (port discovery).
    let (status, body) = send(&env, get_jwt("/v2/health", &owner_jwt)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["ok"], true);
    let (status, _) = send(&env, get_jwt("/v2/episodes", &owner_jwt)).await;
    assert_eq!(status, StatusCode::OK);

    // ...but a different account's (validly signed) JWT does not.
    let other = auth_jwt::test_keys::token("someone-else");
    let (status, _) = send(&env, get_jwt("/v2/health", &other)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // And the LAN token keeps working (transition path + provisioning secret).
    let (status, _) = send(&env, get("/v2/health")).await;
    assert_eq!(status, StatusCode::OK);
}

/// The credential split's core guarantee: a wrong-account identity degrades AI
/// to a TYPED reason and costs nothing else. Under the old single-bearer
/// scheme this exact request shape (one string serving as both capability and
/// identity) was a total 401 — tokenizer, dictionary, capture all dead over a
/// credential only AI needs.
#[tokio::test]
async fn wrong_account_header_degrades_ai_only() {
    let env = test_env();
    provision_owner(&env, "owner-sub").await;
    let other = auth_jwt::test_keys::token("someone-else");

    // Local endpoints: untouched by the mismatched identity.
    let (status, body) = send(&env, get_split("/v2/health", &other)).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    let (status, _) = send(&env, get_split("/v2/episodes", &other)).await;
    assert_eq!(status, StatusCode::OK);

    // AI: off, and it says WHY — the account is real, just not this machine's.
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/explain",
            &other,
            serde_json::json!({ "term": "は", "text": "猫は寝る" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["explanation"], serde_json::Value::Null);
    assert_eq!(body["unavailable"], "accountMismatch");

    // Same contract on /v2/segment: rule-based tokens still come back.
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/segment",
            &other,
            serde_json::json!({ "lang": "xx", "text": "hola" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["ai"], false);
    assert_eq!(body["unavailable"], "accountMismatch");
    assert!(!body["tokens"].as_array().unwrap().is_empty());
}

/// An identity the daemon can't verify — expired token, or (here) trust never
/// provisioned because the desktop app hasn't signed in — is NOT a mismatch:
/// "sign into the same account" would be wrong advice, so it gets its own name.
#[tokio::test]
async fn unverifiable_header_reads_as_unverified_not_mismatch() {
    let env = test_env();

    // No trust provisioned: even the true owner's token can't verify yet.
    let owner = auth_jwt::test_keys::token("owner-sub");
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/explain",
            &owner,
            serde_json::json!({ "term": "x", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["unavailable"], "accountUnverified");

    // Provisioned, but the header is garbage — still unverified, not mismatch.
    provision_owner(&env, "owner-sub").await;
    let (status, body) = send(
        &env,
        post_json_split(
            "/v2/explain",
            "not-a-jwt",
            serde_json::json!({ "term": "x", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["unavailable"], "accountUnverified");
}

/// A LAN-token caller sending no identity at all: AI is off with `noAccount` —
/// the daemon reports the absence it can see, nothing more.
#[tokio::test]
async fn lan_only_caller_reads_no_account() {
    let env = test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/explain",
            serde_json::json!({ "term": "x", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["explanation"], serde_json::Value::Null);
    assert_eq!(body["unavailable"], "noAccount");
}

/// `X-Savi-Account` is identity, never capability: without a valid
/// Authorization it opens nothing, owner's token or not.
#[tokio::test]
async fn account_header_grants_no_access() {
    let env = test_env();
    provision_owner(&env, "owner-sub").await;
    let owner = auth_jwt::test_keys::token("owner-sub");

    let headerless_auth = Request::builder()
        .uri("/v2/health")
        .header("x-savi-account", &owner)
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, headerless_auth).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let wrong_bearer = Request::builder()
        .uri("/v2/health")
        .header(header::AUTHORIZATION, "Bearer nope")
        .header("x-savi-account", &owner)
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, wrong_bearer).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn auth_trust_requires_a_credential_and_valid_body() {
    let env = test_env();

    // No credential → the middleware rejects the trust call itself.
    let unauthed = Request::builder()
        .method("POST")
        .uri("/v2/auth/trust")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": "x" })
            .to_string(),
        ))
        .unwrap();
    let (status, _) = send(&env, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Authed but useless payloads → 400, and JWT auth stays fail-closed.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": { "keys": [] }, "ownerSub": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": "" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &env,
        get_jwt("/v2/health", &auth_jwt::test_keys::token("x")),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn auth_rejects_jwt_in_the_query_string() {
    // `?token=` is the <audio> fallback and stays LAN-token-only: a JWT in a
    // URL would leak into logs/history, so it must NOT authenticate there.
    let env = test_env();
    let jwt = auth_jwt::test_keys::token("owner-sub");
    let (status, _) = send(
        &env,
        post_json(
            "/v2/auth/trust",
            serde_json::json!({ "jwks": auth_jwt::test_keys::jwks(),
                 "ownerSub": "owner-sub" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let via_query = Request::builder()
        .uri(format!("/v2/health?token={jwt}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, via_query).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

// ── Episode transcript (hover-only gist source) ──────────────────────────

#[tokio::test]
async fn auth_accepts_header_and_query_token() {
    let env = test_env();

    let (status, body) = send(&env, get("/v2/health")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    let query = Request::builder()
        .uri(format!("/v2/health?token={TOKEN}"))
        .body(Body::empty())
        .unwrap();
    let (status, _) = send(&env, query).await;
    assert_eq!(status, StatusCode::OK);
}

// ── Id validation ────────────────────────────────────────────────────────

#[tokio::test]
async fn info_reports_version_and_build_stamp_behind_auth() {
    let env = test_env();
    let (status, body) = send(&env, get("/v2/info")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["service"], "savi-daemon");
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    assert!(!body["gitSha"].as_str().unwrap().is_empty());

    // No credential → 401, like every other route.
    let bare = Request::builder()
        .uri("/v2/info")
        .body(Body::empty())
        .unwrap();
    let res = build_router(env.state.clone()).oneshot(bare).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}
