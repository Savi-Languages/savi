use super::*;
#[test]
fn revoked_consent_stops_the_next_fallback_request() {
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("review-analysis-anthropic", Err(503))
            .with_chat("review-analysis-gemini", Ok("{}")),
    );
    let ai = AiState::from_parts(
        vec![
            ChatProvider::new("anthropic", true, "x"),
            ChatProvider::new("gemini", false, "x"),
        ],
        vec![],
        fake.clone(),
    );
    let result = analyze_review(&ai, &UserAi::default(), &[], || {
        if fake.chat_specs().is_empty() {
            Ok(())
        } else {
            Err("disabled".into())
        }
    });
    assert_eq!(result.err().as_deref(), Some("disabled"));
    assert_eq!(fake.chat_specs().len(), 1);
}
#[test]
fn permanent_failures_stop_while_transient_routes_can_retry_or_fall_back() {
    for (second, expected) in [
        (402, "provider_attention:"),
        (429, "provider_unavailable"),
        (503, "provider_unavailable"),
    ] {
        let fake = Arc::new(
            FakeLlm::new()
                .with_chat("review-analysis-anthropic", Err(401))
                .with_chat("review-analysis-openrouter", Err(second)),
        );
        let ai = AiState::from_parts(
            vec![
                ChatProvider::new("anthropic", true, "x"),
                ChatProvider::new("openrouter", false, "x"),
            ],
            vec![],
            fake.clone(),
        );
        let error = analyze_review(&ai, &UserAi::default(), &[], || Ok(()))
            .err()
            .unwrap();
        assert!(error.starts_with(expected), "{error}");
        if second == 402 {
            assert!(
                error.contains("anthropic:401")
                    && error.contains("openrouter:402")
            );
        }
        assert_eq!(fake.chat_calls().len(), 2);
    }
    let fake = Arc::new(
        FakeLlm::new()
            .with_chat("review-analysis-anthropic", Err(401))
            .with_chat("review-analysis-gemini", Ok("{}")),
    );
    let ai = AiState::from_parts(
        vec![
            ChatProvider::new("anthropic", true, "x"),
            ChatProvider::new("gemini", false, "x"),
        ],
        vec![],
        fake,
    );
    let user = UserAi::default();
    assert!(analyze_review(&ai, &user, &[], || Ok(())).is_ok());
}
