use super::*;

#[test]
fn the_settings_screen_names_the_models_this_file_actually_calls() {
    // `AI_PROVIDERS[].defaultModel` renders as "model (default X)" in the
    // BYO-key form and beside every stored key, so it is a promise about
    // what the cloud will call. It drifted once: three ids there outlived
    // the models, and every chain entry 404'd. Checked from Rust because
    // the constants live here — packages/ui would have to re-parse them.
    let ts = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/ui/src/lib/aiProviders.ts");
    let Ok(src) = std::fs::read_to_string(&ts) else {
        // A crates-only checkout is a different tree, not a failure.
        eprintln!("skipping: {} not present", ts.display());
        return;
    };
    // `id: "groq",` … `defaultModel: "openai/gpt-oss-120b",`
    let claimed = |id: &str| -> String {
        let at = src
            .find(&format!("id: \"{id}\","))
            .unwrap_or_else(|| panic!("{id} is not listed in aiProviders.ts"));
        let key = "defaultModel: \"";
        let start = src[at..].find(key).expect("no defaultModel after the id")
            + at
            + key.len();
        let end =
            src[start..].find('"').expect("unterminated defaultModel") + start;
        src[start..end].to_string()
    };
    assert_eq!(claimed("openrouter"), DEFAULT_OPENROUTER_MODELS[0]);
    assert_eq!(claimed("gemini"), DEFAULT_GEMINI_MODEL);
    assert_eq!(claimed("groq"), DEFAULT_GROQ_MODEL);
    assert_eq!(claimed("cerebras"), DEFAULT_CEREBRAS_MODEL);
    assert_eq!(claimed("openai"), DEFAULT_OPENAI_MODEL);
    assert_eq!(claimed("anthropic"), DEFAULT_ANTHROPIC_MODEL);

    // And the learning defaults: `learningModel: "…"` after the id.
    let learning = |id: &str| -> String {
        let at = src.find(&format!("id: \"{id}\",")).unwrap();
        let key = "learningModel: \"";
        let start = src[at..]
            .find(key)
            .unwrap_or_else(|| panic!("no learningModel after {id}"))
            + at
            + key.len();
        let end = src[start..].find('"').unwrap() + start;
        src[start..end].to_string()
    };
    assert_eq!(learning("anthropic"), STRONG_ANTHROPIC_MODEL);
    assert_eq!(learning("openrouter"), STRONG_OPENROUTER_MODEL);
    assert_eq!(learning("gemini"), STRONG_GEMINI_MODEL);
}

#[test]
fn the_users_learning_model_applies_to_their_own_key() {
    // `ai.learningModel.anthropic` is the learner saying what the cards
    // are worth to them — on the key they pay for.
    let fake = Arc::new(
        FakeLlm::new().with_chat("learning-card-anthropic", Ok("card")),
    );
    let ai = AiState::from_parts(vec![], vec![], fake.clone());
    let user = UserAi {
        chat: vec![ChatProvider::own("anthropic", true, "small")],
        learning_models: HashMap::from([(
            "anthropic".to_string(),
            "claude-sonnet-5".to_string(),
        )]),
        ..UserAi::default()
    };
    let reply =
        strong_learning_chat(&ai, &user, &msgs(), 3000, "learning-card")
            .unwrap();
    assert_eq!(reply.model, "claude-sonnet-5");
}

#[test]
fn savis_key_ignores_the_users_learning_model() {
    // The review's blocker: pick an expensive learning model, delete the
    // key it was for, and savi's key used to keep paying for it.
    let fake = Arc::new(
        FakeLlm::new().with_chat("learning-card-anthropic", Ok("card")),
    );
    let ai = AiState::from_parts(
        vec![ChatProvider::new("anthropic", true, "small")],
        vec![],
        fake.clone(),
    );
    let user = UserAi {
        learning_models: HashMap::from([(
            "anthropic".to_string(),
            "claude-sonnet-5".to_string(),
        )]),
        ..UserAi::default()
    };
    let reply =
        strong_learning_chat(&ai, &user, &msgs(), 3000, "learning-card")
            .unwrap();
    assert_eq!(reply.model, STRONG_ANTHROPIC_MODEL);
}

#[test]
fn fast_profile_prefers_groq_and_cerebras() {
    let ai = AiState::from_parts(
        vec![
            ChatProvider::new("openrouter", false, "qwen"),
            ChatProvider::new("cerebras", false, "llama"),
            ChatProvider::new("groq", false, "llama"),
        ],
        vec![],
        Arc::new(FakeLlm::new()),
    );
    let fast: Vec<_> = ai
        .ordered(Profile::Fast)
        .into_iter()
        .map(|p| p.name)
        .collect();
    assert_eq!(fast, vec!["cerebras", "groq", "openrouter"]);
    let quality: Vec<_> = ai
        .ordered(Profile::Quality)
        .into_iter()
        .map(|p| p.name)
        .collect();
    assert_eq!(
        quality,
        vec!["openrouter", "cerebras", "groq"],
        "quality keeps configured order"
    );
}
