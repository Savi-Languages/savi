use super::engagement::session_body;
use super::fixtures::{
    get, get_split, post_json, post_json_split, provision_owner, send, test_env,
};
use super::*;

fn scoped(mut req: Request<Body>, handle: &str) -> Request<Body> {
    req.headers_mut()
        .insert("x-savi-outbox", handle.parse().unwrap());
    req
}

#[tokio::test]
async fn outbox_keeps_verified_events_with_their_original_account() {
    let env = test_env();
    let url = "https://cloud.invalid";
    let a = env.state.outbox.bind(url, "alice");
    provision_owner(&env, "alice").await;
    let jwt = auth_jwt::test_keys::token("alice");
    let session = "/v2/events/session";
    let read = || get("/v2/outbox?limit=1");
    let ack = |body| post_json("/v2/outbox/ack", body);
    let local = session_body("local", 90_000);
    send(&env, post_json(session, local)).await;
    let events = [
        (session, session_body("alice-1", 90_000)),
        (
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx", "text": "mokuhi",
                "source": "watch:demo:11",
                "occurredAtMs": 1_753_189_200_000_i64,
            }),
        ),
        (
            "/v2/words/mark-known",
            serde_json::json!({
                "lang": "xx", "lemma": "mokuhi",
            }),
        ),
    ];
    for (path, event) in events {
        let req = post_json_split(path, &jwt, event);
        assert_eq!(send(&env, req).await.0, StatusCode::OK);
    }
    let (_, first) = send(&env, scoped(read(), &a)).await;
    for key in ["encounters", "actions", "sessions"] {
        assert_eq!(first[key].as_array().unwrap().len(), 1, "{key}");
    }
    assert_eq!(first["sessions"][0]["id"], "alice-1");
    let ids = serde_json::json!({
        "encounterIds": [first["encounters"][0]["id"]],
        "actionIds": [first["actions"][0]["id"]],
        "sessionIds": ["alice-1", "local"],
    });

    let b = env.state.outbox.bind(url, "bob");
    // The previous trust pin still verifies Alice during the switch.
    let late = post_json_split(session, &jwt, session_body("late", 90_000));
    send(&env, late).await;
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    for id in ["alice-1", "bob-1"] {
        let req = post_json_split(session, &bob, session_body(id, 90_000));
        send(&env, req).await;
    }
    let blocked = StatusCode::FORBIDDEN;
    assert_eq!(send(&env, read()).await.0, blocked);
    assert_eq!(send(&env, scoped(read(), &a)).await.0, blocked);
    let stale = scoped(ack(ids.clone()), &a);
    assert_eq!(send(&env, stale).await.0, blocked);
    let (_, second) = send(&env, scoped(read(), &b)).await;
    assert_eq!(second["sessions"][0]["id"], "bob-1");
    assert_eq!(second["actions"], serde_json::json!([]));
    assert_eq!(second["encounters"], serde_json::json!([]));
    send(&env, scoped(ack(ids.clone()), &b)).await;

    let other = env.state.outbox.bind("https://other.invalid", "alice");
    let (_, other) = send(&env, scoped(read(), &other)).await;
    assert_eq!(other["sessions"], serde_json::json!([]));
    let back = env.state.outbox.bind(url, "alice");
    assert_eq!(send(&env, scoped(read(), &back)).await.1, first);
    send(&env, scoped(ack(ids), &back)).await;
    let (_, after) = send(&env, scoped(read(), &back)).await;
    for key in ["encounters", "actions", "sessions"] {
        assert_eq!(after[key], serde_json::json!([]));
    }
    env.state.outbox.clear();
    assert_eq!(send(&env, scoped(read(), &back)).await.0, blocked);
    for req in [
        read(),
        ack(serde_json::json!({"sessionIds": ["local"]})),
        get_split("/v2/outbox", &bob),
        post_json_split(
            "/v2/outbox/ack",
            &bob,
            serde_json::json!({"sessionIds": ["local"]}),
        ),
    ] {
        assert_eq!(send(&env, req).await.0, blocked);
    }
    let store = env.state.store.lock().unwrap();
    assert_eq!(store.outbox(None).pending_sessions(10).unwrap().len(), 2);
}

async fn expect_request_waiting(
    mut request: std::pin::Pin<&mut impl std::future::Future>,
) {
    std::future::poll_fn(|cx| {
        assert!(request.as_mut().poll(cx).is_pending());
        std::task::Poll::Ready(())
    })
    .await;
}

#[tokio::test]
async fn outbox_queues_verified_extension_events_during_startup_recovery() {
    let env = test_env();
    provision_owner(&env, "alice").await;
    env.state.outbox.clear();
    let jwt = auth_jwt::test_keys::token("alice");
    let session = "/v2/events/session";
    let daemon_base = &env.state.config.cloud_url;
    let sync_base = "http://127.0.0.1:8083";
    assert_ne!(daemon_base, sync_base);
    let engagement = send(
        &env,
        post_json_split(session, &jwt, session_body("verified", 90_000)),
    );
    let watched = send(
        &env,
        post_json_split(
            "/v2/events/watched",
            &jwt,
            serde_json::json!({
                "lang": "xx", "text": "mokuhi", "source": "watch:fixture:1",
            }),
        ),
    );
    tokio::pin!(engagement, watched);
    expect_request_waiting(engagement.as_mut()).await;
    expect_request_waiting(watched.as_mut()).await;

    assert!(env.state.outbox.configure_cloud_base(sync_base));
    assert!(!env
        .state
        .outbox
        .configure_cloud_base("http://localhost:8083"));
    assert!(!env.state.outbox.matches_cloud_base(daemon_base));
    let (engagement, watched) = tokio::join!(engagement, watched);
    assert_eq!(engagement.0, StatusCode::OK);
    assert_eq!(watched.0, StatusCode::OK);
    assert_eq!(
        send(&env, post_json(session, session_body("unverified", 90_000)))
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(send(&env, get("/v2/outbox")).await.0, StatusCode::FORBIDDEN);
    let other = env.state.outbox.bind(daemon_base, "alice");
    let (_, batch) = send(&env, scoped(get("/v2/outbox"), &other)).await;
    assert_eq!(batch["sessions"], serde_json::json!([]));
    let alice = env.state.outbox.bind(sync_base, "alice");
    let (_, batch) = send(&env, scoped(get("/v2/outbox"), &alice)).await;
    assert_eq!(batch["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(batch["sessions"][0]["id"], "verified");
    assert_eq!(batch["encounters"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn outbox_rejects_waiting_extension_write_after_account_switch() {
    let env = test_env();
    provision_owner(&env, "alice").await;
    env.state.outbox.clear();
    let jwt = auth_jwt::test_keys::token("alice");
    let pending = send(
        &env,
        post_json_split(
            "/v2/events/session",
            &jwt,
            session_body("original", 90_000),
        ),
    );
    tokio::pin!(pending);
    expect_request_waiting(pending.as_mut()).await;

    let base = "http://127.0.0.1:8083";
    let bob = env.state.outbox.bind(base, "bob");
    provision_owner(&env, "bob").await;
    assert!(env.state.outbox.configure_cloud_base(base));
    assert_eq!(pending.await.0, StatusCode::CONFLICT);
    let (_, batch) = send(&env, scoped(get("/v2/outbox"), &bob)).await;
    assert_eq!(batch["sessions"], serde_json::json!([]));
    let store = env.state.store.lock().unwrap();
    assert!(store.outbox(None).pending_sessions(10).unwrap().is_empty());
}

#[tokio::test]
async fn outbox_wait_times_out_without_guessing_a_destination() {
    let env = test_env();
    env.state.outbox.clear();
    env.state
        .outbox
        .wait_for_cloud_base(std::time::Duration::ZERO)
        .await;
    assert!(env.state.outbox.extension_producer("alice").is_err());
}

#[tokio::test]
async fn outbox_delayed_trust_cannot_replace_the_current_account() {
    let env = test_env();
    env.state.outbox.provisioning("bob".into());
    provision_owner(&env, "bob").await;
    let bob = auth_jwt::test_keys::token("bob");
    let body = serde_json::json!({"episodeId":"ep", "lineId":0});
    for path in ["/v2/events/heard", "/v2/events/flag"] {
        let mut req = post_json(path, body.clone());
        req.headers_mut().insert(
            header::AUTHORIZATION,
            format!("Bearer {bob}").parse().unwrap(),
        );
        assert_eq!(send(&env, req).await.0, StatusCode::CONFLICT);
    }
    env.state.outbox.bind("test", "bob");
    let late = post_json(
        "/v2/auth/trust",
        serde_json::json!({
            "jwks": auth_jwt::test_keys::jwks(), "ownerSub": "alice",
        }),
    );
    assert_eq!(send(&env, late).await.0, StatusCode::CONFLICT);
    assert_eq!(env.state.trust.verified_subject(&bob).unwrap(), "bob");
}

#[tokio::test]
async fn outbox_rejects_a_stale_desktop_session() {
    let env = test_env();
    send(
        &env,
        post_json("/v2/events/session", session_body("local", 90_000)),
    )
    .await;
    let mut stale = get("/v2/outbox");
    stale
        .headers_mut()
        .insert("x-savi-outbox", "expired".parse().unwrap());
    assert_eq!(send(&env, stale).await.0, StatusCode::FORBIDDEN);
    let (_, local) = send(&env, get("/v2/outbox")).await;
    assert_eq!(local["sessions"][0]["id"], "local");
}

#[tokio::test]
async fn outbox_drains_pending_events_and_ack_clears_them() {
    // Push-only sync: the client drains the daemon's outbox and pushes to the
    // cloud itself (the daemon never talks to the cloud). The word report is
    // read from the cloud, not the daemon.
    let env = test_env();
    {
        let store = env.state.store.lock().unwrap();
        store
            .outbox(None)
            .insert_encounter(&TokenEncounter::new("xx", "ganbaru", None))
            .unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::flagged("xx", "yameru", None))
            .unwrap();
    }

    let (status, batch) = send(&env, get("/v2/outbox")).await;
    assert_eq!(status, StatusCode::OK, "body: {batch}");
    assert_eq!(batch["encounters"].as_array().unwrap().len(), 1);
    assert_eq!(batch["actions"].as_array().unwrap().len(), 1);
    let enc_id = batch["encounters"][0]["id"].as_str().unwrap().to_string();
    let act_id = batch["actions"][0]["id"].as_str().unwrap().to_string();

    // Ack the ids the cloud accepted → the outbox is empty.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/outbox/ack",
            serde_json::json!({ "encounterIds": [enc_id],
                 "actionIds": [act_id] }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, batch2) = send(&env, get("/v2/outbox")).await;
    assert!(batch2["encounters"].as_array().unwrap().is_empty());
    assert!(batch2["actions"].as_array().unwrap().is_empty());
}

// ── Static player serving ────────────────────────────────────────────────
