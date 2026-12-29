use super::fixtures::{get, post_json, send, test_env, write_sidecar};
use super::*;

#[tokio::test]
async fn flag_skips_known_lemmas_and_reports_the_rest() {
    let env = test_env();
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "shitteru shiranai shiranai", 0, 2000)],
    );
    {
        let store = env.state.store.lock().unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::marked_known("xx", "shitteru"))
            .unwrap();
    }

    let (status, body) = send(
        &env,
        post_json(
            "/v2/events/flag",
            serde_json::json!({ "episodeId": "ep1", "lineId": 0 }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let flagged = body["flagged"].as_array().unwrap();
    assert_eq!(flagged.len(), 1);
    assert_eq!(flagged[0]["lemma"], "shiranai");
    assert_eq!(flagged[0]["reading"], "yomi-shiranai");

    let store = env.state.store.lock().unwrap();
    let actions = store.outbox(None).pending_actions(10).unwrap();
    assert_eq!(actions.iter().filter(|a| a.lemma == "shiranai").count(), 1);
    // Lemma-only actions (flag/mark-known) — no encounters, so the lemmatizer
    // is never consulted; `|_| None` is fine here.
    let buckets = savi_core::vocab::buckets(&*store, "xx", |_| None).unwrap();
    assert_eq!(buckets.get("shiranai").copied(), Some(Bucket::WordBox));
    assert_eq!(buckets.get("shitteru").copied(), Some(Bucket::Known));
}

#[tokio::test]
async fn mark_known_makes_lemma_invisible_to_synthesis() {
    let env = test_env();
    write_sidecar(&env, "ep1", Some("xx"), &[(0, "wakaru shiranai", 0, 2000)]);

    let (status, body) = send(
        &env,
        post_json(
            "/v2/words/mark-known",
            serde_json::json!({ "lang": "xx", "lemma": "wakaru" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true);

    let (status, body) = send(&env, get("/v2/episodes/ep1/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["knownTokens"], 1);
    let new_lemmas: Vec<&str> = body["new"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["lemma"].as_str().unwrap())
        .collect();
    assert_eq!(new_lemmas, vec!["shiranai"]);
}

#[tokio::test]
async fn annotated_returns_tokens_with_lemmas_and_buckets() {
    let env = test_env();
    write_sidecar(
        &env,
        "ep1",
        Some("xx"),
        &[(0, "wakaru shiranai noise_x", 0, 2000)],
    );
    // Put shiranai in the word box (a flag promotes it).
    {
        let store = env.state.store.lock().unwrap();
        store
            .outbox(None)
            .insert_action(&LearningAction::flagged("xx", "shiranai", None))
            .unwrap();
    }

    let (status, body) = send(&env, get("/v2/episodes/ep1/annotated")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["lang"], "xx");
    let tokens = body["lines"][0]["tokens"].as_array().unwrap();
    // Three words plus the two spaces between them, re-emitted as inert gap
    // tokens so the surfaces still concatenate back to the line (offset-safe).
    assert_eq!(tokens.len(), 5);
    let joined: String =
        tokens.iter().map(|t| t["text"].as_str().unwrap()).collect();
    assert_eq!(joined, "wakaru shiranai noise_x");

    assert_eq!(tokens[0]["text"], "wakaru");
    assert_eq!(tokens[0]["lemma"], "wakaru");
    // Gap token between words: no lemma, no bucket — it never colors.
    assert_eq!(tokens[1]["text"], " ");
    assert!(tokens[1].get("lemma").is_none(), "gap token has no lemma");
    assert!(tokens[1].get("bucket").is_none(), "gap token has no bucket");
    // Flagged content word carries its bucket for coloring.
    assert_eq!(tokens[2]["text"], "shiranai");
    assert_eq!(body["rawTokens"], body["tokens"]);
    assert_eq!(tokens[2]["bucket"], "word_box");
    // noise_ → 記号 → non-reportable: no lemma, no bucket.
    assert_eq!(tokens[4]["text"], "noise_x");
    assert!(
        tokens[4].get("lemma").is_none(),
        "non-content token has no lemma"
    );
    assert!(
        tokens[4].get("bucket").is_none(),
        "non-content token has no bucket"
    );
    // ASCII surfaces carry no furigana reading (kanji-only).
    assert!(
        tokens[0].get("reading").is_none(),
        "no reading without kanji"
    );
}

#[tokio::test]
async fn annotated_400s_when_no_analyzer_for_the_language() {
    let env = test_env();
    // 'zz' has no registered analyzer → the player falls back to plain text.
    write_sidecar(&env, "ep1", Some("zz"), &[(0, "hola", 0, 1000)]);
    let (status, _) = send(&env, get("/v2/episodes/ep1/annotated")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn annotated_normalizes_track_language_variants() {
    let env = test_env();
    // The extension reports a CC variant; the base ("xx") has an analyzer, so
    // furigana/coloring still resolves (the real-world ja-CC case).
    write_sidecar(&env, "ep1", Some("xx-CC"), &[(0, "wakaru", 0, 1000)]);
    let (status, body) = send(&env, get("/v2/episodes/ep1/annotated")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["lang"], "xx");
    assert_eq!(body["lines"][0]["tokens"][0]["text"], "wakaru");
}

#[tokio::test]
async fn synthesis_uses_default_lang_when_sidecar_has_none() {
    let env = test_env();
    write_sidecar(&env, "ep1", None, &[(0, "kotoba", 0, 1000)]);

    let (status, body) = send(&env, get("/v2/episodes/ep1/synthesis")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["lang"], "xx");
}

// ── Dictionary (embedded JMdict) ─────────────────────────────────────────

#[tokio::test]
async fn dict_looks_up_japanese_and_empties_other_languages() {
    let env = test_env();
    // 猫 (cat), percent-encoded.
    let (status, body) = send(&env, get("/v2/dict/ja/%E7%8C%AB")).await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["term"], "猫");
    let glosses: Vec<String> = body["entries"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|e| e["senses"].as_array().unwrap())
        .flat_map(|s| s["glosses"].as_array().unwrap())
        .map(|g| g.as_str().unwrap().to_lowercase())
        .collect();
    assert!(
        glosses.iter().any(|g| g.contains("cat")),
        "expected 'cat', got {glosses:?}"
    );

    // ja-CC normalizes to ja and still resolves.
    let (_, body) = send(&env, get("/v2/dict/ja-CC/%E7%8C%AB")).await;
    assert!(!body["entries"].as_array().unwrap().is_empty());

    // No dictionary for other languages yet → empty (graceful).
    let (status, body) = send(&env, get("/v2/dict/es/gato")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["entries"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn tokenize_splits_a_line_into_tokens() {
    let env = test_env();
    let (status, body) = send(
        &env,
        post_json(
            "/v2/tokenize",
            serde_json::json!({ "lang": "xx", "text": "wakaru shiranai" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["lang"], "xx");
    let tokens = body["tokens"].as_array().unwrap();
    // Two words plus the gap token for the space between them.
    assert_eq!(tokens.len(), 3);
    assert_eq!(tokens[0]["text"], "wakaru");
    assert_eq!(tokens[1]["text"], " ");
    assert_eq!(tokens[2]["text"], "shiranai");
    assert_eq!(body["rawTokens"], body["tokens"]);

    // No analyzer for the language → 400, so the extension shows no popup.
    let (status, _) = send(
        &env,
        post_json(
            "/v2/tokenize",
            serde_json::json!({ "lang": "zz", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn segment_falls_back_to_rule_based_and_keeps_the_line_intact() {
    let env = test_env();
    // lang "xx" is non-Japanese → segment_line short-circuits to None (no
    // provider call, no network) → the endpoint returns the rule-based tokens.
    let (status, body) = send(
        &env,
        post_json(
            "/v2/segment",
            serde_json::json!({ "lang": "xx", "text": "wakaru shiranai" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "body: {body}");
    assert_eq!(body["ai"], false);
    let tokens = body["tokens"].as_array().unwrap();
    assert_eq!(
        tokens.len(),
        3,
        "two words + the gap token, same as /v2/tokenize"
    );
    // Offset invariant at the HTTP boundary: surfaces join back to the line.
    let joined: String =
        tokens.iter().map(|t| t["text"].as_str().unwrap()).collect();
    assert_eq!(joined, "wakaru shiranai");

    // No analyzer for the language → 400 (matches /v2/tokenize).
    let (status, _) = send(
        &env,
        post_json(
            "/v2/segment",
            serde_json::json!({ "lang": "zz", "text": "x" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn anki_routes_map_connection_failure_to_bad_gateway() {
    let env = test_env();

    let (status, _) = send(&env, get("/v2/anki/decks")).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);

    let (status, _) = send(
        &env,
        post_json(
            "/v2/anki/import",
            serde_json::json!({ "lang": "xx",
                 "deck": "Mining",
                 "wordField": "Word" }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}
