use super::fixtures::{ai_with, app, post, post_noauth, send};
use super::*;

#[tokio::test]
async fn research_requires_auth_and_a_search_provider() {
    let app = app(ai_with(FakeLlm::new()));
    let body = serde_json::json!({"messages":[{"role":"user","content":"series \
         numbering"}]});
    assert_eq!(
        send(&app, post_noauth("/v2/ai/research", body.clone()))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(&app, post("/v2/ai/research", body)).await.0,
        StatusCode::NOT_IMPLEMENTED
    );
}

struct ResearchOnly;

impl savi_cloud::ai::LlmTransport for ResearchOnly {
    fn research(
        &self,
        provider: &ChatProvider,
        _: &[savi_cloud::ai::ChatMessage],
    ) -> Result<savi_cloud::ai::ResearchResponse, savi_cloud::ai::LlmError>
    {
        assert_eq!(provider.name, "openrouter");
        Ok(savi_cloud::ai::ResearchResponse {
            text: "Numbering evidence".into(),
            truncated: false,
            sources: vec![savi_cloud::ai::ResearchSource {
                url: "https://example.com/guide".into(),
                title: "Guide".into(),
                content: None,
            }],
        })
    }
    fn chat(
        &self,
        _: &ChatProvider,
        _: &[savi_cloud::ai::ChatMessage],
        _: u32,
    ) -> Result<savi_cloud::ai::Completion, savi_cloud::ai::LlmError> {
        panic!("ungrounded fallback must not run")
    }
    fn translate(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: std::time::Duration,
    ) -> Result<savi_cloud::ai::DeeplResult, savi_cloud::ai::LlmError> {
        unreachable!()
    }
}

#[tokio::test]
async fn research_preserves_sources_and_rejects_oversized_input() {
    let app = app(Some(AiState::from_parts(
        vec![
            ChatProvider::new("groq", false, "fast"),
            ChatProvider::new("openrouter", false, "search"),
        ],
        vec![],
        Arc::new(ResearchOnly),
    )));
    let (status, body) = send(
        &app,
        post(
            "/v2/ai/research",
            serde_json::json!({"messages":[{"role":"user",
        "content":"series numbering"}]}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["sources"][0]["url"], "https://example.com/guide");
    let (status, _) = send(
        &app,
        post(
            "/v2/ai/research",
            serde_json::json!({"messages":[{"role":"user",
        "content":"x".repeat(60001)}]}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

// ── SV-10: the user's own keys come first ────────────────────────────────────
