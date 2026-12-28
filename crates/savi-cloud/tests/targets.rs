use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use savi_cloud::{
    auth::Auth,
    build_router,
    store::{InMemoryStore, Store},
    AppState,
};
use savi_core::{
    analyzer::AnalyzerRegistry, subtitle::parse_subtitles,
    targets::build_profile,
};
use std::sync::Arc;
use tower::ServiceExt;

fn state(store: Arc<InMemoryStore>) -> Arc<AppState> {
    Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth: Auth::Dev,
        drive: None,
        ai: None,
        posters: None,
        media: None,
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    })
}
async fn seed(store: &InMemoryStore) {
    let a = AnalyzerRegistry::new().get("es").unwrap();
    let p = build_profile(
        a.as_ref(),
        &parse_subtitles(
            "1\n00:00:01,000 --> 00:00:03,000\nLa casa es grande.\n",
        )
        .unwrap(),
    );
    store
        .target_profile_put(
            "targets-profile-1:es:1:1:1",
            &serde_json::to_string(&p).unwrap(),
        )
        .await
        .unwrap();
}
async fn get(
    app: &axum::Router,
    auth: &str,
    path: &str,
) -> (StatusCode, serde_json::Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(path)
                .header("Authorization", auth)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    (
        status,
        serde_json::from_slice(
            &response.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap(),
    )
}
const PATH: &str = "/v2/episodes/1/1/1/targets?lang=es";

#[tokio::test]
async fn regional_queries_reuse_the_base_profile_and_keep_limits() {
    let store = Arc::new(InMemoryStore::default());
    seed(&store).await;
    let app = build_router(state(store));
    let auth = "Bearer dev:leon";
    let season = "/v2/shows/1/season/1/targets?lang=es";
    for (path, field) in [(PATH, "targets"), (season, "topWords")] {
        let (status, base) = get(&app, auth, path).await;
        assert_eq!(status, StatusCode::OK, "{base}");
        assert!(!base[field].as_array().unwrap().is_empty());
        for tag in ["es-ES", "ES_mx"] {
            let url = path.replace("lang=es", &format!("lang={tag}"));
            let (status, body) = get(&app, auth, &url).await;
            assert_eq!(status, StatusCode::OK, "{url}: {body}");
            assert_eq!(body[field], base[field], "{url}");
        }
        for raw in ["es-12345678901234", "-ES"] {
            let invalid = path.replace("lang=es", &format!("lang={raw}"));
            let (status, _) = get(&app, auth, &invalid).await;
            assert_eq!(status, StatusCode::BAD_REQUEST);
        }
    }
}

#[tokio::test]
async fn targets_require_auth_and_only_use_public_cached_profiles() {
    let store = Arc::new(InMemoryStore::default());
    seed(&store).await;
    let app = build_router(state(store));
    assert_eq!(get(&app, "", PATH).await.0, StatusCode::UNAUTHORIZED);
    let (status, body) = get(&app, "Bearer dev:leon", PATH).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["source"], "rules");
    assert!(!body["targets"].as_array().unwrap().is_empty());
    assert_eq!(
        get(
            &app,
            "Bearer dev:leon",
            "/v2/episodes/2/1/1/targets?lang=es"
        )
        .await
        .0,
        StatusCode::PRECONDITION_FAILED
    );
}

#[tokio::test]
async fn durable_picks_survive_restart_and_known_words_are_account_specific() {
    let store = Arc::new(InMemoryStore::default());
    seed(&store).await;
    let (_, before) =
        get(&build_router(state(store.clone())), "Bearer dev:leon", PATH).await;
    let (_, restart) =
        get(&build_router(state(store.clone())), "Bearer dev:leon", PATH).await;
    assert_eq!(before, restart);
    store
        .ingest(
            "leon",
            savi_core::sync::EventBatch {
                actions: vec![
                    savi_core::encounter::LearningAction::marked_known(
                        "es", "casa",
                    ),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let app = build_router(state(store));
    let (_, after) = get(&app, "Bearer dev:leon", PATH).await;
    assert!(after["targets"]
        .as_array()
        .unwrap()
        .iter()
        .all(|t| t["lemma"] != "casa"));
    let (_, other) = get(&app, "Bearer dev:ishaq", PATH).await;
    assert!(other["targets"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["lemma"] == "casa"));
}

#[tokio::test]
async fn ai_enrichment_cannot_invent_candidates_or_corrupt_scores() {
    use savi_cloud::ai::{AiState, ChatProvider, FakeLlm};
    let store = Arc::new(InMemoryStore::default());
    seed(&store).await;
    let configured = |reply: &str| {
        let mut state = Arc::try_unwrap(state(store.clone())).ok().unwrap();
        state.ai = Some(AiState::from_parts(
            vec![ChatProvider::new("groq", false, "test")],
            vec![],
            Arc::new(FakeLlm::new().with_chat("groq", Ok(reply))),
        ));
        build_router(Arc::new(state))
    };
    let (_, invalid) = get(
        &configured(
            r#"[{"lemma":"invented","gloss":"x","reading":null,"reason":"x"}]"#,
        ),
        "Bearer dev:invalid",
        PATH,
    )
    .await;
    assert_eq!(invalid["source"], "rules");
    let (_, valid) = get(
        &configured(concat!(
            r#"[{"lemma":"casa","gloss":"house","reading":null,"reason":"#,
            r#""Repeated setting word"}]"#,
        )),
        "Bearer dev:valid",
        PATH,
    )
    .await;
    assert_eq!(valid["source"], "ai");
    assert_eq!(valid["targets"][0]["gloss"], "house");
    assert_eq!(valid["targets"][0]["count"], 1);
    let (_, restart) =
        get(&build_router(state(store)), "Bearer dev:valid", PATH).await;
    assert_eq!(valid, restart);
}

#[tokio::test]
async fn provider_profile_is_singleflight_shared_and_never_uses_private_uploads(
) {
    use savi_cloud::{
        opensubs::{FakeOpenSubtitles, FakeOutcome},
        store::{ApiKeyRow, KeyCaps, SubtitleUploadRow},
    };
    let store = Arc::new(InMemoryStore::default());
    store
        .api_key_put(
            "leon",
            ApiKeyRow {
                id: "key".into(),
                provider: "opensubtitles".into(),
                key_value: "fake".into(),
                label: None,
                exhausted_until_ms: 0,
                created_at_ms: 0,
                model: None,
                sealed: false,
            },
            KeyCaps::NONE,
        )
        .await
        .unwrap();
    store
        .subtitle_upload_put(
            "leon",
            SubtitleUploadRow {
                lang: "es".into(),
                tmdb_id: 1,
                season_number: 1,
                episode_number: 1,
                file_name: None,
                content:
                    "1\n00:00:01,000 --> 00:00:03,000\nMi secreto privado.\n"
                        .into(),
                created_at_ms: 0,
            },
        )
        .await
        .unwrap();
    let provider = Arc::new(FakeOpenSubtitles::new().with_episode(
        1,
        1,
        1,
        FakeOutcome::Content(
            "1\n00:00:01,000 --> 00:00:03,000\nLa casa.\n".into(),
        ),
    ));
    let mut s = Arc::try_unwrap(state(store.clone())).ok().unwrap();
    s.subs = provider.clone();
    let app = build_router(Arc::new(s));
    let (a, b) = tokio::join!(
        get(&app, "Bearer dev:leon", PATH),
        get(&app, "Bearer dev:leon", PATH)
    );
    assert_eq!(a.0, StatusCode::OK);
    assert_eq!(a.1, b.1);
    assert_eq!(provider.calls().len(), 1);
    assert!(!a.1.to_string().contains("secreto"));
    let (status, other) =
        get(&build_router(state(store)), "Bearer dev:ishaq", PATH).await;
    assert_eq!(status, StatusCode::OK, "{other}");
    assert!(!other.to_string().contains("secreto"));
}

#[tokio::test]
async fn japanese_rules_have_dictionary_glosses_and_frequency_bands() {
    let store = Arc::new(InMemoryStore::default());
    let analyzer = AnalyzerRegistry::new().get("ja").unwrap();
    let p = build_profile(
        analyzer.as_ref(),
        &parse_subtitles(
            "1\n00:00:01,000 --> 00:00:03,000\n手術を始めます。\n",
        )
        .unwrap(),
    );
    store
        .target_profile_put(
            "targets-profile-1:ja:1:1:1",
            &serde_json::to_string(&p).unwrap(),
        )
        .await
        .unwrap();
    let (status, body) = get(
        &build_router(state(store)),
        "Bearer dev:ishaq",
        "/v2/episodes/1/1/1/targets?lang=ja",
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let word = body["targets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["lemma"] == "手術")
        .unwrap();
    assert!(word["gloss"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(word["reading"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(
        word["band"], 3,
        "ranked 手術 should use its Japanese frequency band"
    );
}

#[tokio::test]
async fn target_feedback_is_replayed_and_suppression_is_show_and_account_scoped(
) {
    let store = Arc::new(InMemoryStore::default());
    seed(&store).await;
    let profile = store
        .target_profile_get("targets-profile-1:es:1:1:1")
        .await
        .unwrap()
        .unwrap();
    store
        .target_profile_put("targets-profile-1:es:2:1:1", &profile)
        .await
        .unwrap();
    let app = build_router(state(store.clone()));
    get(&app, "Bearer dev:leon", PATH).await;
    for (lemma, kind) in [
        ("casa", "target_dismissed_not_this"),
        ("grande", "target_dismissed_known"),
    ] {
        let action = serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::new_v4().to_string(),
                 "lang": "es",
                 "lemma": lemma,
            "kind": kind,
                 "source": "episode:1:S1E1",
                 "occurredAtMs": 1000,
             "createdAtMs": 1000
        }))
        .unwrap();
        store
            .ingest(
                "leon",
                savi_core::sync::EventBatch {
                    actions: vec![action],
                    ..Default::default()
                },
            )
            .await
            .unwrap();
    }
    let (_, after) = get(&app, "Bearer dev:leon", PATH).await;
    assert!(after["targets"]
        .as_array()
        .unwrap()
        .iter()
        .all(|t| t["lemma"] != "casa" && t["lemma"] != "grande"));
    let (_, other_show) = get(
        &app,
        "Bearer dev:leon",
        "/v2/episodes/2/1/1/targets?lang=es",
    )
    .await;
    assert!(other_show["targets"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["lemma"] == "casa"));
    assert!(other_show["targets"]
        .as_array()
        .unwrap()
        .iter()
        .all(|t| t["lemma"] != "grande"));
    let (_, other_user) = get(&app, "Bearer dev:other", PATH).await;
    assert!(other_user["targets"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["lemma"] == "casa"));
    let (_, restarted) =
        get(&build_router(state(store)), "Bearer dev:leon", PATH).await;
    assert_eq!(after, restarted);
}

#[tokio::test]
async fn season_targets_use_only_cached_profiles_and_discount_future_words() {
    let store = Arc::new(InMemoryStore::default());
    let analyzer = AnalyzerRegistry::new().get("es").unwrap();
    for (episode, text) in [
        (1, "casa casa casa casa casa"),
        (2, "casa casa casa casa casa"),
        (6, "gato gato gato gato gato gato gato gato gato gato"),
    ] {
        let profile = build_profile(
            analyzer.as_ref(),
            &parse_subtitles(&format!(
                "1\n00:00:01,000 --> 00:00:03,000\n{text}\n"
            ))
            .unwrap(),
        );
        store
            .target_profile_put(
                &format!("targets-profile-1:es:1:1:{episode}"),
                &serde_json::to_string(&profile).unwrap(),
            )
            .await
            .unwrap();
    }
    let app = build_router(state(store));
    let path = "/v2/shows/1/season/1/targets?lang=es";
    assert_eq!(get(&app, "", path).await.0, StatusCode::UNAUTHORIZED);
    let (status, data) = get(&app, "Bearer dev:leon", path).await;
    assert_eq!(status, StatusCode::OK, "{data}");
    let first = data["episodes"][0]["targets"].as_array().unwrap();
    let p = first.iter().find(|t| t["lemma"] == "casa").unwrap();
    let q = first.iter().find(|t| t["lemma"] == "gato").unwrap();
    assert!(p["score"].as_f64().unwrap() > q["score"].as_f64().unwrap());
    assert_eq!(q["episodesAway"], 5);
    assert!(!data["topWords"].as_array().unwrap().is_empty());
    let (status, empty) = get(
        &app,
        "Bearer dev:leon",
        "/v2/shows/2/season/1/targets?lang=es",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty["episodes"], serde_json::json!([]));
}

#[tokio::test]
async fn mining_check_reads_fresh_combined_knowledge_and_current_export_opt_in()
{
    let store = Arc::new(InMemoryStore::default());
    seed(&store).await;
    let app = build_router(state(store.clone()));
    let request = |lang: &str| {
        Request::builder()
            .method("POST")
            .uri("/v2/targets/check")
            .header("Authorization", "Bearer dev:leon")
            .header("Content-Type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "lang":lang, "tmdb":1,
                    "lemmas":["casa","gato","grande","otro"]
                })
                .to_string(),
            ))
            .unwrap()
    };
    let response = app.clone().oneshot(request("es")).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    store
        .ingest(
            "leon",
            savi_core::sync::EventBatch {
                actions: vec![
                    savi_core::encounter::LearningAction::marked_known(
                        "es", "casa",
                    ),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();
    for (lang, lemma) in [("es", "grande"), ("es-MX", "otro"), ("fr", "gato")] {
        let dismissed = serde_json::from_value(serde_json::json!({
            "id": uuid::Uuid::new_v4().to_string(), "lang":lang, "lemma":lemma,
            "kind":"target_dismissed_not_this", "source":"episode:1:S1E1",
            "occurredAtMs":1000, "createdAtMs":1000
        }))
        .unwrap();
        store
            .ingest(
                "leon",
                savi_core::sync::EventBatch {
                    actions: vec![dismissed],
                    ..Default::default()
                },
            )
            .await
            .unwrap();
    }
    for lang in ["es", "es-ES", "ES_mx"] {
        let response = app.clone().oneshot(request(lang)).await.unwrap();
        let value: serde_json::Value = serde_json::from_slice(
            &response.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(value["account"], "leon");
        assert_eq!(value["eligible"], serde_json::json!(["gato"]));
        assert_eq!(value["autoMineToAnki"], false);
    }
}
