use super::*;

#[test]
fn translate_uses_first_deepl_key() {
    let ai = AiState::from_parts(
        chain(),
        vec!["k1".into(), "k2".into()],
        Arc::new(FakeLlm::new().with_deepl("k1", Ok(("hola", Some("EN"))))),
    );
    let req = TranslateRequest {
        mode: TranslationMode::Gloss,
        text: "hi".into(),
        target_lang: "es".into(),
        source_lang: None,
        context: None,
    };
    let out = run_translate(&ai, &req, &UserAi::default()).unwrap();
    assert_eq!(out.text, "hola");
    assert_eq!(out.provider, "deepl");
    assert_eq!(out.detected_source_lang.as_deref(), Some("EN"));
}

#[test]
fn translate_forwards_context_to_deepl() {
    let fake = Arc::new(FakeLlm::new().with_deepl("k1", Ok(("banco", None))));
    let ai = AiState::from_parts(vec![], vec!["k1".into()], fake.clone());
    let req = TranslateRequest {
        mode: TranslationMode::Gloss,
        text: "bank".into(),
        target_lang: "es".into(),
        source_lang: None,
        context: Some("I sat on the bank of the river.".into()),
    };
    let out = run_translate(&ai, &req, &UserAi::default()).unwrap();
    assert_eq!(out.text, "banco");
    // The whole-sentence context reached the DeepL transport verbatim.
    assert_eq!(
        fake.deepl_contexts(),
        vec![Some("I sat on the bank of the river.".to_string())]
    );
}

#[test]
fn translate_messages_weaves_in_context_without_translating_it() {
    let with = translate_messages(
        TranslationMode::Gloss,
        "banco",
        "en",
        Some("es"),
        Some("el banco del río"),
    );
    let user = &with.last().unwrap().content;
    assert!(
        user.contains("el banco del río"),
        "context present in the prompt: {user}"
    );
    assert!(
        user.contains("ONLY the target text"),
        "instructs not to translate the context"
    );
    // No context → the original one-line form (no "Context:" scaffold).
    let without = translate_messages(
        TranslationMode::Gloss,
        "banco",
        "en",
        Some("es"),
        None,
    );
    assert!(!without.last().unwrap().content.contains("Context:"));
}

#[test]
fn sentence_translation_preserves_the_dialogue_and_rejects_partial_answers() {
    let wire = serde_json::json!({
        "mode": "sentence", "text": "そうですか。", "targetLang": "en",
        "sourceLang": "ja", "context": "雨でした。\nそうですか。\n傘は？",
    });
    let req: TranslateRequest = serde_json::from_value(wire.clone()).unwrap();
    assert_eq!(req.mode, TranslationMode::Sentence);
    let messages = translate_messages(
        req.mode,
        &req.text,
        &req.target_lang,
        req.source_lang.as_deref(),
        req.context.as_deref(),
    );
    assert!(messages[0].content.contains("entire target sentence"));
    assert!(messages[1]
        .content
        .contains(req.context.as_deref().unwrap()));

    let mut legacy = wire;
    legacy.as_object_mut().unwrap().remove("mode");
    let old: TranslateRequest = serde_json::from_value(legacy).unwrap();
    assert_eq!(old.mode, TranslationMode::Gloss);
    let fake = FakeLlm::new().with_truncated_chat("openrouter", "Is that");
    let ai = AiState::from_parts(chain(), vec![], Arc::new(fake));
    assert!(run_translate(&ai, &req, &UserAi::default()).is_none());
}

#[test]
fn translate_falls_through_exhausted_deepl_keys_then_to_llm() {
    // k1 quota (456, no retry), k2 quota → LLM fallback (groq answers).
    let fake = FakeLlm::new()
        .with_deepl("k1", Err(456))
        .with_deepl("k2", Err(456))
        .with_chat("openrouter", Err(500))
        .with_chat("groq", Ok("hola (llm)"));
    let ai = AiState::from_parts(
        chain(),
        vec!["k1".into(), "k2".into()],
        Arc::new(fake),
    );
    let req = TranslateRequest {
        mode: TranslationMode::Gloss,
        text: "hi".into(),
        target_lang: "es".into(),
        source_lang: None,
        context: None,
    };
    let out = run_translate(&ai, &req, &UserAi::default()).unwrap();
    assert_eq!(out.text, "hola (llm)");
    assert_eq!(out.provider, "llm:groq");
    assert_eq!(out.detected_source_lang, None);
}

#[test]
fn translate_429_on_deepl_retries_once_then_next_key() {
    // Keep an Arc<FakeLlm> handle so the call log is inspectable after the
    // fake is shared into AiState (Arc<FakeLlm> coerces to Arc<dyn
    // LlmTransport>).
    let fake = Arc::new(
        FakeLlm::new()
            // rate limit → retry once, still fails
            .with_deepl("k1", Err(429))
            .with_deepl("k2", Ok(("hola", None))),
    );
    let ai = AiState::from_parts(
        vec![],
        vec!["k1".into(), "k2".into()],
        fake.clone(),
    );
    let req = TranslateRequest {
        mode: TranslationMode::Gloss,
        text: "hi".into(),
        target_lang: "ES".into(),
        source_lang: None,
        context: None,
    };
    let out = run_translate(&ai, &req, &UserAi::default()).unwrap();
    assert_eq!(out.text, "hola");
    assert_eq!(out.provider, "deepl");
    // k1 hit twice (429 is transient → one retry), then k2 once.
    assert_eq!(fake.deepl_calls(), vec!["k1", "k1", "k2"]);
}

#[test]
fn reasoning_effort_is_sent_only_where_it_was_measured() {
    // Opt-in per provider: `reasoning_effort` is a real parameter on some
    // APIs and an unknown field on others, and an unknown field is a 400
    // on the strict ones.
    let mut groq = ChatProvider::new("groq", false, "openai/gpt-oss-120b");
    groq.low_reasoning = true;
    let body = openai_body(&groq, vec![], 700);
    assert_eq!(body["reasoning_effort"], "low");

    let other = ChatProvider::new("openrouter", false, "qwen");
    assert!(openai_body(&other, vec![], 700)
        .get("reasoning_effort")
        .is_none());
}

#[test]
fn a_chain_that_only_ever_thinks_reports_that_as_the_reason() {
    let fake = FakeLlm::new().with_truncated_chat("groq", "");
    let providers = vec![ChatProvider::new("groq", false, "thinky")];
    let failure = run_chat(&fake, &providers, &msgs(), 300)
        .expect_err("nothing to return");
    assert!(
        failure.summary().contains("reasoning"),
        "{}",
        failure.summary()
    );
    // NOT a configuration fault: the model exists, it just thought too
    // long.
    assert!(!failure.all_model_errors());
}

#[test]
fn deepl_url_selects_free_for_fx_keys() {
    assert_eq!(deepl_url("abc:fx"), DEEPL_FREE_URL);
    assert_eq!(deepl_url("abc"), DEEPL_PRO_URL);
}

#[test]
fn deepl_lang_codes_map_correctly() {
    assert_eq!(deepl_target("es"), "ES");
    assert_eq!(deepl_target("en"), "EN-US");
    assert_eq!(deepl_target("ja-JP"), "JA");
    assert_eq!(deepl_source("en"), "EN");
}
