use super::fixtures::{
    get, post_json, post_json_split, send, test_env, write_sidecar,
};
use super::*;

#[tokio::test]
async fn target_mining_requires_heard_evidence_and_is_durable_without_anki() {
    let env = test_env();
    let jwt = auth_jwt::test_keys::token("owner-sub");
    env.state
        .trust
        .install(&auth_jwt::test_keys::jwks(), "owner-sub")
        .unwrap();
    let at = savi_core::event::now_ms();
    let body = serde_json::json!({"account":"owner-sub",
        "episodeId":"netflix:1",
        "tmdb":1,
        "lineStartMs":1000,
        "occurredAtMs":at,
        "lang":"xx",
        "lineText":"casa grande",
        "surface":"casa",
        "lemma":"casa",
        "gloss":"house",
        "eligible":true,
        "autoMineToAnki":false});
    let (status, _) = send(
        &env,
        post_json_split("/v2/targets/mine", &jwt, body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let mut e =
        TokenEncounter::new("xx", "casa", Some("watch:netflix:1:1000".into()));
    e.occurred_at_ms = at;
    env.state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .insert_encounter(&e)
        .unwrap();
    let mut legacy = body.clone();
    legacy.as_object_mut().unwrap().remove("eligible");
    let mut no_consent = body.clone();
    no_consent.as_object_mut().unwrap().remove("autoMineToAnki");
    for incomplete in [legacy.clone(), no_consent] {
        let (status, _) =
            send(&env, post_json_split("/v2/targets/mine", &jwt, incomplete))
                .await;
        assert_eq!(status, StatusCode::CONFLICT);
    }
    // A LAN-only client can supply a decision but no verified account.
    let (status, _) =
        send(&env, post_json("/v2/targets/mine", body.clone())).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    for (request, created) in [(body, true), (legacy, false)] {
        let (status, result) =
            send(&env, post_json_split("/v2/targets/mine", &jwt, request))
                .await;
        assert_eq!(status, StatusCode::OK, "{result}");
        assert_eq!(result["ok"], true);
        assert_eq!(result["created"], created);
        assert_eq!(result["noteId"], serde_json::Value::Null);
    }
    assert_eq!(
        env.state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_actions(100)
            .unwrap()
            .len(),
        1
    );
    let actions = env
        .state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .pending_actions(100)
        .unwrap();
    // Later knowledge evidence must keep winning.
    assert_eq!(actions[0].occurred_at_ms, at);
    let reopened = EventStore::open(&env.state.config.db_path).unwrap();
    assert!(reopened
        .target_mine_get(&actions[0].id, "owner-sub")
        .unwrap()
        .is_some());
    assert!(reopened
        .target_mine_get(&actions[0].id, "another-user")
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn target_mining_honors_eligibility_and_reconciles_lost_anki_reply() {
    let mut env = test_env();
    let jwt = auth_jwt::test_keys::token("owner-sub");
    env.state
        .trust
        .install(&auth_jwt::test_keys::jwks(), "owner-sub")
        .unwrap();
    let at = savi_core::event::now_ms();
    let body = serde_json::json!({"account":"owner-sub",
        "episodeId":"netflix:1",
        "tmdb":1,
        "lineStartMs":1000,
        "occurredAtMs":at,
        "lang":"xx",
        "lineText":"casa grande",
        "surface":"casa",
        "lemma":"casa",
        "exportToAnki":true,
        "eligible":true,
        "autoMineToAnki":true});
    let mut e =
        TokenEncounter::new("xx", "casa", Some("watch:netflix:1:1000".into()));
    e.occurred_at_ms = at;
    env.state
        .store
        .lock()
        .unwrap()
        .outbox(None)
        .insert_encounter(&e)
        .unwrap();
    for (account, expected) in [
        ("other", StatusCode::FORBIDDEN),
        ("owner-sub", StatusCode::OK),
    ] {
        let mut request = body.clone();
        request["account"] = account.into();
        request["eligible"] = false.into();
        let (status, _) =
            send(&env, post_json_split("/v2/targets/mine", &jwt, request))
                .await;
        assert_eq!(status, expected);
        assert!(env
            .state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_actions(100)
            .unwrap()
            .is_empty());
    }
    let mut added = false;
    let (anki, server) = crate::test_http::json_exchanges(6, move |request| {
        let json: serde_json::Value =
            serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap())
                .unwrap();
        let result = match json["action"].as_str().unwrap() {
            "findNotes" => {
                if added {
                    serde_json::json!([42])
                } else {
                    serde_json::json!([])
                }
            }
            "createDeck" => serde_json::json!(1),
            "modelNames" => serde_json::json!([]),
            "createModel" => serde_json::json!({}),
            "addNote" => {
                assert!(!added, "must never submit another addNote");
                assert_eq!(
                    json["params"]["note"]["options"]["allowDuplicate"],
                    false
                );
                added = true;
                // Anki committed the note, but the response was lost.
                return None;
            }
            other => panic!("unexpected action {other}"),
        };
        Some(serde_json::json!({"result":result,"error":null}).to_string())
    });
    Arc::get_mut(&mut env.state).unwrap().config.anki_url = anki;
    // Concurrent replays exercise both the durable artifact and export
    // serialization.
    let (a, b) = tokio::join!(
        send(
            &env,
            post_json_split("/v2/targets/mine", &jwt, body.clone())
        ),
        send(&env, post_json_split("/v2/targets/mine", &jwt, body))
    );
    for (status, result) in [a, b] {
        assert_eq!(status, StatusCode::OK, "{result}");
        assert_eq!(result["noteId"], 42);
        assert_eq!(result["ankiPending"], false);
    }
    assert_eq!(
        env.state
            .store
            .lock()
            .unwrap()
            .outbox(None)
            .pending_actions(100)
            .unwrap()
            .len(),
        1
    );
    server.join().unwrap();
}

#[tokio::test]
async fn target_analysis_preserves_raw_compounds_for_hover_and_player() {
    struct SplitJapanese;
    impl Analyzer for SplitJapanese {
        fn lang(&self) -> &'static str {
            "ja"
        }
        fn analyze(&self, _: &str) -> Vec<AnalyzedToken> {
            ["理事", "長"]
                .into_iter()
                .map(|w| AnalyzedToken {
                    surface: w.into(),
                    lemma: w.into(),
                    pos: "名詞".into(),
                    pos_sub: "一般".into(),
                    reading: None,
                })
                .collect()
        }
    }
    let env = test_env();
    env.state.analyzers.preload("ja", Arc::new(SplitJapanese));
    let (status, body) = send(
        &env,
        post_json(
            "/v2/tokenize",
            serde_json::json!({"lang":"ja","text":"理事長"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tokens"][0]["lemma"], "理事長");
    assert_eq!(body["rawTokens"][0]["lemma"], "理事");
    assert_eq!(body["rawTokens"][1]["lemma"], "長");
    write_sidecar(
        &env,
        "target-compound",
        Some("ja"),
        &[(0, "理事長", 0, 1000)],
    );
    let (status, body) =
        send(&env, get("/v2/episodes/target-compound/annotated")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lines"][0]["tokens"][0]["lemma"], "理事長");
    assert_eq!(body["lines"][0]["tokens"][0]["parts"][0]["lemma"], "理事");
}

// ── POST /v2/audio/fragment (the Drive migration's remuxer) ──────────────
