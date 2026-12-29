use super::*;

#[test]
fn anthropic_usage_is_read_including_the_cache_counters() {
    let resp = serde_json::json!({ "usage": {
        "input_tokens": 400, "output_tokens": 90,
        "cache_read_input_tokens": 1300, "cache_creation_input_tokens": 0
    }});
    assert_eq!(
        anthropic_usage(&resp),
        Some(Usage {
            input_tokens: 400,
            output_tokens: 90,
            cache_read_tokens: 1300,
            cache_write_tokens: 0
        })
    );
    assert_eq!(anthropic_usage(&serde_json::json!({})), None);
}

#[test]
fn openai_usage_reads_cached_tokens_where_reported() {
    let resp = serde_json::json!({ "usage": {
        "prompt_tokens": 1700, "completion_tokens": 90,
        "prompt_tokens_details": { "cached_tokens": 1280 }
    }});
    assert_eq!(openai_usage(&resp).unwrap().cache_read_tokens, 1280);
    let bare = serde_json::json!({ "usage": { "prompt_tokens": 10,
         "completion_tokens": 2 } });
    assert_eq!(openai_usage(&bare).unwrap().cache_read_tokens, 0);
}

#[test]
fn anthropic_max_tokens_stop_reason_is_truncation() {
    let cut = serde_json::json!({
        "content": [{ "text": "half" }], "stop_reason": "max_tokens"
    });
    assert!(anthropic_truncated(&cut));

    let done = serde_json::json!({
        "content": [{ "text": "all of it" }], "stop_reason": "end_turn"
    });
    assert!(!anthropic_truncated(&done));
    assert!(
        !anthropic_truncated(&serde_json::json!({})),
        "empty body must not panic"
    );
}

#[test]
fn run_chat_reports_truncation_to_the_caller() {
    let fake = FakeLlm::new().with_truncated_chat("openrouter", "cut off mid-");
    let out = run_chat(&fake, &chain(), &msgs(), 100).unwrap();
    assert_eq!(out.text, "cut off mid-");
    assert!(out.truncated, "the flag must survive to the HTTP response");
}

#[test]
fn run_chat_does_not_burn_the_chain_on_a_truncated_reply() {
    // The ceiling is ours, not the provider's — every provider would hit
    // it, so falling through would just waste calls and still return a
    // fragment.
    let fake = FakeLlm::new()
        .with_truncated_chat("openrouter", "fragment")
        .with_chat("groq", Ok("complete answer"));
    let out = run_chat(&fake, &chain(), &msgs(), 100).unwrap();
    assert_eq!(out.provider, "openrouter");
    assert_eq!(
        fake.chat_calls(),
        vec!["openrouter"],
        "must not try the next provider"
    );
}

#[test]
fn run_chat_falls_through_when_reasoning_ate_the_whole_budget() {
    // REVERSED 2026-08-30, and the reversal is the interesting part.
    //
    // This test used to assert the opposite, on the argument that "the
    // ceiling is ours, so every provider would hit it". The field
    // disagreed: whether the ceiling is hit depends on how much the MODEL
    // thinks, not on the ceiling alone. Groq's gpt-oss-120b spent
    // 372–1318 reasoning characters on one identical prompt and returned
    // nothing about one turn in five, while a non-reasoning model answers
    // the same prompt inside the same budget comfortably.
    //
    // Falling through costs one extra call in the bad case and rescues the
    // turn in the good one. The sibling test above still holds for a
    // truncated but NON-empty reply — there we have a fragment, and a
    // cut-off answer really does beat spending the chain to get another.
    let fake = FakeLlm::new()
        .with_truncated_chat("openrouter", "")
        .with_chat("groq", Ok("complete answer"));
    let out = run_chat(&fake, &chain(), &msgs(), 100)
        .expect("the next provider answers");
    assert_eq!(out.provider, "groq");
    assert_eq!(fake.chat_calls(), vec!["openrouter", "groq"]);
}

#[test]
fn an_empty_untruncated_reply_still_falls_through() {
    // A provider that simply returned nothing (not a budget problem) is a
    // failure of THAT provider — the next one may well answer.
    let fake = FakeLlm::new()
        .with_chat("openrouter", Ok(""))
        .with_chat("groq", Ok("answer"));
    let out = run_chat(&fake, &chain(), &msgs(), 100).unwrap();
    assert_eq!(out.provider, "groq");
}

#[test]
fn completion_constructors_match_struct_literals() {
    assert_eq!(
        Completion::finished("done"),
        Completion {
            text: "done".into(),
            truncated: false,
            usage: None
        }
    );
    assert_eq!(
        Completion::truncated("cut"),
        Completion {
            text: "cut".into(),
            truncated: true,
            usage: None
        }
    );
}

#[test]
fn a_complete_reply_is_not_flagged() {
    let fake = FakeLlm::new().with_chat("openrouter", Ok("a whole answer"));
    let out = run_chat(&fake, &chain(), &msgs(), 100).unwrap();
    assert!(!out.truncated);
}
