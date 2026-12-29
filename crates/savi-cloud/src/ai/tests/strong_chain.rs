use super::*;

#[test]
fn anthropic_extracts_answer_after_reasoning_blocks() {
    let reply = parse_anthropic_completion(&serde_json::json!({
        "content":[{"type":"thinking","thinking":"private reasoning"},
                   {"type":"text","text":"{\"decision\":"},
                   {"type":"text","text":"\"save\"}"}],
        "stop_reason":"end_turn"
    }))
    .unwrap();
    assert_eq!(reply.text, "{\"decision\":\"save\"}");
    assert!(!reply.truncated);
    let err = parse_anthropic_completion(&serde_json::json!({
        "content":[{"type":"thinking","thinking":"private reasoning"}],
        "stop_reason":"max_tokens"
    }))
    .err()
    .expect("no text is an error");
    let LlmError::Other(why) = err else {
        panic!("expected Other, got {err:?}")
    };
    assert!(why.contains("stop_reason: max_tokens"), "{why}");
    assert!(!why.contains("private reasoning"), "{why}");
}

#[test]
fn short_calls_cap_effort_on_models_that_think_by_default() {
    let body = |model: &str, max| {
        anthropic_body(
            &ChatProvider::new("anthropic", true, model),
            &[ChatMessage {
                role: "user".into(),
                content: "hola".into(),
                cache: false,
            }],
            max,
        )
    };
    for model in ["claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-1"] {
        assert_eq!(
            body(model, DEFAULT_CHAT_MAX_TOKENS)["output_config"]["effort"],
            "low",
            "{model}",
        );
        // The planner asked for room to think; it keeps the default.
        assert!(body(model, 6000).get("output_config").is_none());
    }
    // Haiku 4.5 rejects `effort` outright.
    assert!(body("claude-haiku-4-5-20251001", 512)
        .get("output_config")
        .is_none());
}

#[test]
fn learning_cards_use_the_strong_chain_without_repeating_generic_models() {
    let fake = Arc::new(
        FakeLlm::new().with_chat("learning-card-anthropic", Ok("card details")),
    );
    let ai = AiState::from_parts(
        vec![
            ChatProvider::new("groq", false, "old"),
            ChatProvider::new("anthropic", true, "small"),
        ],
        vec![],
        fake.clone(),
    );
    let reply = strong_learning_chat(
        &ai,
        &UserAi::default(),
        &msgs(),
        3000,
        "learning-card",
    )
    .unwrap();
    assert_eq!(reply.model, "claude-opus-5");
    assert_eq!(fake.chat_calls(), vec!["learning-card-anthropic"]);
}

#[test]
fn the_strong_chain_spends_the_users_own_key_first() {
    // SV-10's promise for every AI path. The Learning profile arrived on
    // sv-49 building its chain from savi's env keys alone, so a user who
    // had brought an Anthropic key still had savi's spent for their
    // learning cards. The user's key leads; savi's is the fallback; the
    // MODEL is still this path's strong choice, not the key's.
    let fake = Arc::new(
        FakeLlm::new().with_chat("learning-card-anthropic", Ok("card")),
    );
    let ai = AiState::from_parts(
        vec![ChatProvider::new("anthropic", true, "small")],
        vec![],
        fake.clone(),
    );
    let mut mine =
        ChatProvider::new("anthropic", true, "claude-haiku-4-5-20251001");
    mine.key = "sk-user".into();
    let user = UserAi {
        chat: vec![mine],
        ..UserAi::default()
    };

    let reply =
        strong_learning_chat(&ai, &user, &msgs(), 3000, "learning-card")
            .unwrap();
    assert_eq!(reply.model, "claude-opus-5");
    let specs = fake.chat_specs();
    assert_eq!(specs.len(), 1);
    assert_eq!(specs[0].1, "sk-user", "the user's credential, not savi's");
    assert_eq!(
        specs[0].2, "claude-opus-5",
        "the strong model, not the key's own"
    );
}

#[test]
fn the_strong_chain_falls_back_to_savis_key_after_the_users() {
    let fake =
        Arc::new(FakeLlm::new().with_chat("learning-card-anthropic", Err(529)));
    let ai = AiState::from_parts(
        vec![ChatProvider::new("anthropic", true, "small")],
        vec![],
        fake.clone(),
    );
    let mut mine = ChatProvider::new("anthropic", true, "x");
    mine.key = "sk-user".into();
    let user = UserAi {
        chat: vec![mine],
        ..UserAi::default()
    };

    assert!(
        strong_learning_chat(&ai, &user, &msgs(), 3000, "learning-card")
            .is_none()
    );
    let keys: Vec<_> = fake.chat_specs().into_iter().map(|s| s.1).collect();
    assert_eq!(
        keys,
        vec!["sk-user".to_string(), "test-key".to_string()],
        "user first, then savi"
    );
}

#[test]
fn a_users_weak_provider_is_not_promoted_into_the_strong_chain() {
    // The user's Groq key is spent on fast paths; it is not a strong model
    // and does not become one by being theirs.
    let fake = Arc::new(
        FakeLlm::new().with_chat("learning-card-anthropic", Ok("card")),
    );
    let ai = AiState::from_parts(
        vec![ChatProvider::new("anthropic", true, "small")],
        vec![],
        fake.clone(),
    );
    let user = UserAi {
        chat: vec![ChatProvider::new("groq", false, "llama")],
        ..UserAi::default()
    };
    strong_learning_chat(&ai, &user, &msgs(), 3000, "learning-card").unwrap();
    assert_eq!(fake.chat_calls(), vec!["learning-card-anthropic"]);
}

#[test]
fn watch_selection_uses_anthropic_with_a_strong_model() {
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("watch-review-anthropic", Ok("{\"decision\":\"save\"}")),
    );
    let ai = AiState::from_parts(
        vec![ChatProvider::new(
            "anthropic",
            true,
            "claude-haiku-4-5-20251001",
        )],
        vec![],
        fake.clone(),
    );
    let reply = select_watch_line(&ai, &UserAi::default(), &msgs())
        .expect("a configured Anthropic key must be usable for hover review");
    assert_eq!(reply.model, "claude-opus-5");
    assert_eq!(fake.chat_calls(), vec!["watch-review-anthropic"]);
}

#[test]
fn watch_selection_falls_back_only_to_other_strong_providers() {
    let fake = Arc::new(
        FakeLlm::new()
            .with_truncated_chat("watch-review-anthropic", "unfinished")
            .with_chat("watch-review-gemini", Ok("complete"))
            .with_chat("groq", Ok("cheap answer")),
    );
    let ai = AiState::from_parts(
        vec![
            ChatProvider::new("groq", false, "small"),
            ChatProvider::new("anthropic", true, "small"),
            ChatProvider::new("gemini", false, "small"),
        ],
        vec![],
        fake.clone(),
    );
    let reply = select_watch_line(&ai, &UserAi::default(), &msgs()).unwrap();
    assert_eq!(reply.model, "gemini-3.1-pro-preview");
    assert_eq!(
        fake.chat_calls(),
        vec!["watch-review-anthropic", "watch-review-gemini"]
    );
}
