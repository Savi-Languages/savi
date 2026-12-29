use super::*;

#[test]
fn openai_length_finish_reason_is_truncation() {
    let cut = serde_json::json!({
        "choices": [{ "message": { "content": "half a thou" },
             "finish_reason": "length" }]
    });
    assert!(openai_truncated(&cut));
}

#[test]
fn openai_other_finish_reasons_are_not_truncation() {
    // `stop` is the normal case; an absent or unknown reason must read as
    // finished, or providers that omit the field would never be cacheable.
    for reason in [
        serde_json::json!("stop"),
        serde_json::json!("tool_calls"),
        serde_json::json!(null),
    ] {
        let resp = serde_json::json!({
            "choices": [{ "message": { "content": "done" },
                 "finish_reason": reason }]
        });
        assert!(
            !openai_truncated(&resp),
            "reason {reason:?} must not read as truncated"
        );
    }
    let missing = serde_json::json!({
        "choices": [{ "message": { "content": "done" } }]
    });
    assert!(
        !openai_truncated(&missing),
        "absent finish_reason must read as finished"
    );
    assert!(
        !openai_truncated(&serde_json::json!({})),
        "empty body must not panic"
    );
}

fn anthropic() -> ChatProvider {
    ChatProvider::new("anthropic", true, "claude-sonnet-5")
}

fn msg(role: &str, content: &str, cache: bool) -> ChatMessage {
    ChatMessage {
        role: role.into(),
        content: content.into(),
        cache,
    }
}

#[test]
fn a_marked_message_becomes_a_cache_breakpoint() {
    // The marker sits on the BLOCK, which is why content goes as blocks
    // rather than strings. Only marked ones carry it.
    let body = anthropic_body(
        &anthropic(),
        &[msg("system", "rules", true), msg("user", "now", false)],
        100,
    );
    assert_eq!(body["system"][0]["text"], "rules");
    assert_eq!(body["system"][0]["cache_control"]["type"], "ephemeral");
    assert_eq!(body["messages"][0]["content"][0]["text"], "now");
    assert!(body["messages"][0]["content"][0]
        .get("cache_control")
        .is_none());
}

#[test]
fn an_unmarked_request_carries_no_markers_at_all() {
    // The planner's case: one call per scene, and a cache write nobody
    // reads back costs 1.25x. Nothing must be marked unless asked.
    let body = anthropic_body(
        &anthropic(),
        &[msg("system", "s", false), msg("user", "u", false)],
        100,
    );
    assert_eq!(body.to_string().matches("cache_control").count(), 0);
}

#[test]
fn the_marker_is_also_honoured_on_a_user_message() {
    let body = anthropic_body(
        &anthropic(),
        &[msg("user", "stable", true), msg("user", "now", false)],
        100,
    );
    assert_eq!(
        body["messages"][0]["content"][0]["cache_control"]["type"],
        "ephemeral"
    );
    assert!(body["messages"][1]["content"][0]
        .get("cache_control")
        .is_none());
}

#[test]
fn breakpoints_stop_at_the_provider_limit() {
    // Anthropic rejects a fifth marker. A client that marks six should
    // lose the extras, not the turn.
    let msgs: Vec<_> = (0..6)
        .map(|i| msg("user", &format!("m{i}"), true))
        .collect();
    let body = anthropic_body(&anthropic(), &msgs, 100);
    assert_eq!(
        body.to_string().matches("cache_control").count(),
        ANTHROPIC_CACHE_BREAKPOINTS
    );
}

#[test]
fn a_request_without_a_system_message_sends_no_system_field() {
    let body = anthropic_body(&anthropic(), &[msg("user", "u", false)], 100);
    assert!(body.get("system").is_none());
}

#[test]
fn cache_defaults_off_on_the_wire() {
    // Older clients do not send it.
    let m: ChatMessage =
        serde_json::from_str(r#"{"role":"user","content":"x"}"#).unwrap();
    assert!(!m.cache);
    let m: ChatMessage =
        serde_json::from_str(r#"{"role":"system","content":"x","cache":true}"#)
            .unwrap();
    assert!(m.cache);
}

#[test]
fn a_request_can_name_the_model_per_provider() {
    // Scene practice runs on its own model without touching the everyday
    // default: the request says which model each of the USER'S providers
    // should use.
    let chain = vec![
        ChatProvider::own("groq", false, "fast"),
        ChatProvider::own("anthropic", true, "claude-haiku-4-5-20251001"),
    ];
    let chosen = HashMap::from([(
        "anthropic".to_string(),
        "claude-sonnet-5".to_string(),
    )]);
    let out = with_models(chain.clone(), &chosen);
    assert_eq!(out[0].model, "fast", "an unnamed provider keeps its model");
    assert_eq!(out[1].model, "claude-sonnet-5");
    // Blank is not a choice.
    let blank = HashMap::from([("anthropic".to_string(), "  ".to_string())]);
    assert_eq!(
        with_models(chain, &blank)[1].model,
        "claude-haiku-4-5-20251001"
    );
}

#[test]
fn openai_itself_is_sent_the_budget_its_reasoning_models_accept() {
    let mut p = ChatProvider::own("openai", false, "o4-mini");
    p.url = OPENAI_URL.into();
    let body = openai_body(&p, vec![], 300);
    assert_eq!(body["max_completion_tokens"], 300);
    assert!(body.get("max_tokens").is_none(), "{body}");

    // An OpenAI-compatible provider keeps the field it knows.
    let groq = ChatProvider::new("groq", false, "openai/gpt-oss-120b");
    assert_eq!(openai_body(&groq, vec![], 300)["max_tokens"], 300);
}

#[test]
fn a_request_cannot_choose_the_model_on_savis_key() {
    // The request is the client's word. On savi's key it is ignored, so
    // no logged-in user can pick what savi's account is billed for.
    let chain = vec![
        ChatProvider::own("anthropic", true, "claude-haiku-4-5-20251001"),
        ChatProvider::new("anthropic", true, "claude-haiku-4-5-20251001"),
    ];
    let chosen =
        HashMap::from([("anthropic".to_string(), "claude-opus-5".to_string())]);
    let out = with_models(chain, &chosen);
    assert_eq!(out[0].model, "claude-opus-5", "the user's own key");
    assert_eq!(out[1].model, "claude-haiku-4-5-20251001", "savi's key");
}
