use super::fixtures::{post_json, send, test_env, write_sidecar};
use super::*;

#[tokio::test]
async fn heard_writes_exposures_for_all_reportable_lemmas() {
    let env = test_env();
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "mokuhi noise_wa keigo", 0, 2000)],
    );

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/heard",
            serde_json::json!({ "episodeId": "ep1",
                 "lineId": 0,
                 "mediaTimeMs": 500 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lemmas"], 2); // noise_wa filtered by the analyzer

    let store = env.state.store.lock().unwrap();
    // Exposures are stored as raw surface TokenEncounters (noise filtered out).
    let surfaces: std::collections::HashSet<String> = store
        .encounters("xx")
        .unwrap()
        .into_iter()
        .map(|e| e.surface)
        .collect();
    assert_eq!(surfaces.len(), 2);
    assert!(surfaces.contains("mokuhi"));
    assert!(surfaces.contains("keigo"));
    assert!(!surfaces.contains("noise_wa"));
}

#[tokio::test]
async fn heard_404s_unknown_line() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "hola", 0, 1000)]);

    let (status, _) = send(
        &env,
        post_json(
            "/v2/events/heard",
            serde_json::json!({ "episodeId": "ep1", "lineId": 9 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn watched_writes_exposures_from_raw_text() {
    let env = test_env();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx",
                "text": "mokuhi noise_wa keigo",
                "source": "watch:netflix:81234567:84210",
                "occurredAtMs": 1_753_189_200_000_i64,
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tokens"], 2); // noise_wa filtered by the analyzer

    let store = env.state.store.lock().unwrap();
    let encounters = store.encounters("xx").unwrap();
    assert_eq!(encounters.len(), 2);
    for e in &encounters {
        assert_eq!(e.source.as_deref(), Some("watch:netflix:81234567:84210"));
        assert_eq!(e.occurred_at_ms, 1_753_189_200_000);
    }
    let surfaces: std::collections::HashSet<&str> =
        encounters.iter().map(|e| e.surface.as_str()).collect();
    assert!(surfaces.contains("mokuhi") && surfaces.contains("keigo"));
}

#[tokio::test]
async fn watched_assigns_encounter_context_with_inline_gloss_winning() {
    use savi_core::encounter::EncounterContext;

    let env = test_env();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx",
                "text": "Mokuhi keigo hanasu wakaru",
                "glossedWords": ["mokuhi", "HANASU"],
                // hanasu in both lists → the inline label wins (passive);
                // wakaru only hovered → active lookup.
                "hoverGlossedWords": ["hanasu", "wakaru"],
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tokens"], 4);
    assert_eq!(body["glossed"], 2);
    assert_eq!(body["hoverGlossed"], 1);

    let store = env.state.store.lock().unwrap();
    let by_surface: std::collections::HashMap<String, EncounterContext> = store
        .encounters("xx")
        .unwrap()
        .into_iter()
        .map(|e| (e.surface, e.encounter_context))
        .collect();
    assert_eq!(
        by_surface.get("Mokuhi"),
        Some(&EncounterContext::Glossed),
        "case-insensitive"
    );
    assert_eq!(by_surface.get("keigo"), Some(&EncounterContext::Bare));
    assert_eq!(
        by_surface.get("hanasu"),
        Some(&EncounterContext::Glossed),
        "inline wins over hover"
    );
    assert_eq!(
        by_surface.get("wakaru"),
        Some(&EncounterContext::HoverGlossed)
    );
}

#[tokio::test]
async fn watched_stores_gloss_labels_from_the_sv20_entry_shape() {
    use savi_core::encounter::EncounterContext;

    let env = test_env();

    // SV-20 extensions send {word, gloss} entries; the two shapes can mix
    // (an old hover list alongside a new glossed list).
    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx",
                "text": "llevar nube keigo",
                "glossedWords": [{ "word": "llevar", "gloss": "to carry" }],
                "hoverGlossedWords": [{ "word": "nube", "gloss": "  cloud " },
                     "keigo"],
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["glossed"], 1);
    assert_eq!(body["hoverGlossed"], 2);

    let store = env.state.store.lock().unwrap();
    let by_surface: std::collections::HashMap<
        String,
        (EncounterContext, Option<String>),
    > = store
        .encounters("xx")
        .unwrap()
        .into_iter()
        .map(|e| (e.surface, (e.encounter_context, e.gloss)))
        .collect();
    assert_eq!(
        by_surface.get("llevar"),
        Some(&(EncounterContext::Glossed, Some("to carry".to_string())))
    );
    // Labels are trimmed; bare-string entries store context without a label.
    assert_eq!(
        by_surface.get("nube"),
        Some(&(EncounterContext::HoverGlossed, Some("cloud".to_string())))
    );
    assert_eq!(
        by_surface.get("keigo"),
        Some(&(EncounterContext::HoverGlossed, None))
    );
}

#[tokio::test]
async fn watched_route_stores_the_hover_dwell_it_was_given() {
    // The dwell is what lets Level 2 tell a deliberate lookup from a cursor
    // crossing the subtitle on its way elsewhere. An entry that omits it must
    // stay None rather than defaulting to zero: None means "no qualifying
    // dwell claimed" (old client, or a reveal the user mined from), and the
    // projection treats the two cases differently.
    let env = test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({
                "lang": "xx",
                "text": "llevar nube keigo",
                "hoverGlossedWords": [
                    { "word": "llevar", "gloss": "to carry", "dwellMs": 1500 },
                    { "word": "nube", "gloss": "cloud", "dwellMs": 300 },
                    { "word": "keigo", "gloss": "honorifics" }
                ],
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["hoverGlossed"], 3);

    let store = env.state.store.lock().unwrap();
    let by_surface: std::collections::HashMap<String, Option<i64>> = store
        .encounters("xx")
        .unwrap()
        .into_iter()
        .map(|e| (e.surface, e.hover_dwell_ms))
        .collect();
    assert_eq!(by_surface.get("llevar"), Some(&Some(1500)));
    assert_eq!(by_surface.get("nube"), Some(&Some(300)));
    assert_eq!(by_surface.get("keigo"), Some(&None));
}

#[tokio::test]
async fn watched_defaults_source_and_occurred_at() {
    let env = test_env();

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({ "lang": "xx", "text": "hola" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tokens"], 1);

    let store = env.state.store.lock().unwrap();
    let encounters = store.encounters("xx").unwrap();
    assert_eq!(encounters[0].source, None);
    assert!(encounters[0].occurred_at_ms > 0);
}

#[tokio::test]
async fn watched_rejects_bad_lang_blank_text_and_missing_auth() {
    let env = test_env();

    // Unknown analyzer → 400 (same contract as every analyzer-backed route).
    let (status, _) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({ "lang": "zz", "text": "hola" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Blank text → 400, nothing stored.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/events/watched",
            serde_json::json!({ "lang": "xx", "text": "   " }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(env
        .state
        .store
        .lock()
        .unwrap()
        .encounters("xx")
        .unwrap()
        .is_empty());

    // No credential → 401 like every other route.
    let unauthed = Request::builder()
        .method("POST")
        .uri("/v2/events/watched")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({ "lang": "xx", "text": "hola" }).to_string(),
        ))
        .unwrap();
    let (status, _) = send(&env, unauthed).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}
