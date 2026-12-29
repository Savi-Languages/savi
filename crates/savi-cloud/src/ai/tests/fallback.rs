use super::*;

fn failed(attempts: &[(&str, &str, &str)]) -> ChainFailure {
    ChainFailure {
        attempts: attempts
            .iter()
            .map(|(p, m, r)| (p.to_string(), m.to_string(), r.to_string()))
            .collect(),
        savi_attempts: 0,
    }
}

#[test]
fn a_failure_on_savis_own_key_does_not_blame_the_learners() {
    // `ai_credit_exhausted` tells the learner to top up THEIR stored key.
    // When every key that failed was savi's, there is nothing of theirs
    // to top up.
    let out_of_credit = (
        "anthropic",
        "claude-sonnet-5",
        "http 400: your credit balance is too low",
    );
    let mut savis = failed(&[out_of_credit]);
    savis.savi_attempts = 1;
    assert_eq!(savis.cause_code(), "ai_service_unavailable");
    // The learner's own key in the mix: theirs IS worth topping up.
    let mut mixed = failed(&[out_of_credit, out_of_credit]);
    mixed.savi_attempts = 1;
    assert_eq!(mixed.cause_code(), "ai_credit_exhausted");
}

#[test]
fn the_chain_names_the_cause_not_the_symptom() {
    // "every AI provider refused or failed" restates what the learner
    // already saw. "every stored key is out of credit" says what to DO.
    // Real bodies, trimmed: these are what the providers actually send.
    assert_eq!(
        failed(&[(
            "anthropic",
            "claude-sonnet-5",
            concat!(
                r#"http 400: {"error":{"type":"#,
                r#""invalid_request_error","message":"Your credit "#,
                r#"balance is too low to access the Anthropic API"}}"#,
            )
        )])
        .cause_code(),
        "ai_credit_exhausted"
    );
    assert_eq!(
        failed(&[(
            "openai",
            "gpt-4o-mini",
            concat!(
                r#"http 429: {"error":{"code":"insufficient_quota","#,
                r#""message":"You exceeded your current quota, "#,
                r#"please check your plan and billing"}}"#,
            )
        )])
        .cause_code(),
        "ai_credit_exhausted",
        "OpenAI sends billing exhaustion as a 429 — the body decides, not \
             the status"
    );
    assert_eq!(
        failed(&[(
            "anthropic",
            "claude-sonnet-5",
            concat!(
                r#"http 429: {"error":{"type":"rate_limit_error","#,
                r#""message":"Number of requests has exceeded your "#,
                r#"rate limit"}}"#,
            )
        )])
        .cause_code(),
        "ai_rate_limited"
    );
    assert_eq!(
        failed(&[(
            "anthropic",
            "claude-sonnet-5",
            concat!(
                r#"http 401: {"error":{"type":"authentication_error","#,
                r#""message":"invalid x-api-key"}}"#,
            )
        )])
        .cause_code(),
        "ai_key_rejected"
    );
    assert_eq!(
        failed(&[(
            "groq",
            "gone-model",
            r#"http 404: {"error":{"code":"model_not_found"}}"#
        )])
        .cause_code(),
        "ai_model_unavailable"
    );
    assert_eq!(
        failed(&[(
            "anthropic",
            "claude-sonnet-5",
            concat!(
                r#"http 400: {"error":{"message":"prompt is too long:"#,
                r#" 250000 tokens > 200000 maximum context length"}}"#,
            )
        )])
        .cause_code(),
        "ai_context_too_long"
    );
    assert_eq!(
        failed(&[(
            "anthropic",
            "claude-sonnet-5",
            "http 529: overloaded_error"
        )])
        .cause_code(),
        "ai_provider_down"
    );
}

#[test]
fn a_cause_is_only_claimed_when_every_provider_agrees() {
    // One key out of credit and another rate limited is not "out of
    // credit" — saying so would send an operator to the wrong place.
    assert_eq!(
        failed(&[
            ("anthropic", "m", "http 400: credit balance is too low"),
            ("groq", "m", "http 429: rate limit reached"),
        ])
        .cause_code(),
        "ai_chain_failed"
    );
}

#[test]
fn a_chain_with_nothing_in_it_is_not_a_failure_of_the_chain() {
    assert_eq!(failed(&[]).cause_code(), "ai_not_configured");
}

#[test]
fn the_providers_own_words_survive_in_the_summary() {
    // The code is the headline; the raw bodies stay for the traceback.
    let f = failed(&[(
        "anthropic",
        "claude-sonnet-5",
        "http 400: credit balance is too low",
    )]);
    assert!(
        f.summary().contains("credit balance is too low"),
        "{}",
        f.summary()
    );
    assert!(f.summary().contains("anthropic"), "{}", f.summary());
}
