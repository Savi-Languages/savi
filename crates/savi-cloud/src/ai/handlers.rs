use super::{
    run_chat, strong_learning_chat, user_ai, with_models, AiState, ApiError,
    ApiResult, AppState, Arc, AuthUser, ChainFailure, ChatRequest,
    ChatResponse, Json, Profile, State, StatusCode, DEFAULT_CHAT_MAX_TOKENS,
    MAX_TOKENS_CAP,
};

/// The `Option<AiState>` gate: 501 when the deployment configured no keys.
pub(super) fn configured(state: &AppState) -> Result<Arc<AiState>, ApiError> {
    state.ai.clone().ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_IMPLEMENTED,
            "AI is not configured on this deployment",
        )
        .at("cloud.ai", "ai_not_configured")
    })
}

/// `POST /v2/ai/chat` — proxy an LLM completion through the provider chain.
pub async fn chat(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(req): Json<ChatRequest>,
) -> ApiResult<Json<ChatResponse>> {
    let ai = configured(&state)?;
    if req.messages.is_empty() {
        return Err(ApiError::bad_request("messages must not be empty"));
    }
    let user_ai = user_ai(&state, &user).await;
    // The user's own keys count towards "configured": a deployment with none
    // of its own still serves someone who brought their own (SV-10).
    if ai.chat_providers.is_empty() && user_ai.chat.is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "no chat provider is configured",
        )
        .at("cloud.ai", "ai_not_configured"));
    }
    // Taken before `req` moves into the blocking task. Truncated because it is
    // client-supplied free text that ends up in an error message.
    let label = req
        .label
        .clone()
        .map(|l| l.chars().take(48).collect::<String>());
    let out = tokio::task::spawn_blocking(move || {
        let max_tokens = req
            .max_tokens
            .unwrap_or(DEFAULT_CHAT_MAX_TOKENS)
            .min(MAX_TOKENS_CAP);
        if req.profile == Profile::Learning {
            // SV-49's strong-model path reports no per-provider reasons, so one
            // attempt row stands in and the 502 still names what was tried.
            strong_learning_chat(
                &ai,
                &user_ai,
                &req.messages,
                max_tokens,
                "learning-card",
            )
            .ok_or_else(|| ChainFailure {
                savi_attempts: 0,
                attempts: vec![(
                    "learning-card".into(),
                    "strong".into(),
                    "no strong provider returned a complete answer".into(),
                )],
            })
        } else {
            let chain =
                with_models(ai.ordered_with(&user_ai, req.profile), &req.model);
            run_chat(ai.transport.as_ref(), &chain, &req.messages, max_tokens)
        }
    })
    .await
    .map_err(|e| ApiError::internal(format!("ai chat task: {e}")))?;
    out.map(Json).map_err(|failure| {
        let what = label.map(|l| format!("{l}: ")).unwrap_or_default();
        // 502 with the reasons attached. The alternative — a bare "all AI
        // providers failed" — is what turned three stale model ids into an
        // afternoon of reading server warnings.
        // The CODE is the cause; the message keeps every provider's own words
        // for the traceback. A configuration fault is also worth saying in as
        // many words, because the fix is a model id rather than a retry.
        let code = failure.cause_code();
        let lead = if code == "ai_model_unavailable" {
            "no configured model is available. This is a configuration fault, \
                 not an outage: "
        } else {
            ""
        };
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format!("{what}{lead}{}", failure.summary()),
        )
        .at("cloud.ai", code)
    })
}
