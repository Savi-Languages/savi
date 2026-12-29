use super::*;

fn msgs() -> Vec<ChatMessage> {
    vec![ChatMessage {
        role: "user".into(),
        content: "hi".into(),
        cache: false,
    }]
}

fn chain() -> Vec<ChatProvider> {
    vec![
        ChatProvider::new("openrouter", false, "qwen"),
        ChatProvider::new("groq", false, "llama"),
        ChatProvider::new("openai", false, "gpt"),
    ]
}

#[test]
fn chat_falls_through_to_the_first_success() {
    let fake = FakeLlm::new()
        .with_chat("openrouter", Err(500))
        .with_chat("groq", Ok("answer"));
    let out = run_chat(&fake, &chain(), &msgs(), 100).unwrap();
    assert_eq!(out.text, "answer");
    assert_eq!(out.provider, "groq");
    // openrouter retried once (transient 500) → called twice, then groq.
    assert_eq!(fake.chat_calls(), vec!["openrouter", "openrouter", "groq"]);
}

#[test]
fn chat_does_not_retry_a_non_transient_error() {
    let fake = FakeLlm::new()
        .with_chat("openrouter", Err(400)) // client error → no retry
        .with_chat("groq", Ok("answer"));
    let out = run_chat(&fake, &chain(), &msgs(), 100).unwrap();
    assert_eq!(out.provider, "groq");
    assert_eq!(
        fake.chat_calls(),
        vec!["openrouter", "groq"],
        "400 must not retry"
    );
}

#[test]
fn chat_all_fail_returns_none() {
    let fake = FakeLlm::new()
        .with_chat("openrouter", Err(500))
        .with_chat("groq", Err(500))
        .with_chat("openai", Err(500));
    assert!(run_chat(&fake, &chain(), &msgs(), 100).is_err());
}

// ── Truncation detection ─────────────────────────────────────────────

mod completions;
mod fallback;
mod profiles;
mod strong_chain;
mod translation;
mod transport;
