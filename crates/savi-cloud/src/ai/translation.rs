use super::{
    configured, run_translate, user_ai, AiState, ApiError, ApiResult, AppState,
    Arc, AuthUser, Json, State, StatusCode, TranslateRequest,
    TranslateResponse, TranslationMode, UserAi, DEEPL_FREE_URL, DEEPL_PRO_URL,
};

/// DeepL free keys carry a `:fx` suffix and use the free host.
pub(super) fn deepl_url(key: &str) -> &'static str {
    if key.ends_with(":fx") {
        DEEPL_FREE_URL
    } else {
        DEEPL_PRO_URL
    }
}

/// DeepL target code: base subtag uppercased; `en` needs a regional variant
/// (bare `EN` is deprecated as a target).
pub(super) fn deepl_target(lang: &str) -> String {
    let base = lang
        .split(['-', '_'])
        .next()
        .unwrap_or(lang)
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "en" => "EN-US".into(),
        other => other.to_ascii_uppercase(),
    }
}

/// DeepL source code: base subtag uppercased (`ES`, `JA`, `EN`).
pub(super) fn deepl_source(lang: &str) -> String {
    lang.split(['-', '_'])
        .next()
        .unwrap_or(lang)
        .trim()
        .to_ascii_uppercase()
}

// ── Handlers ─────────────────────────────────────────────────────────────────

/// `POST /v2/ai/translate` — DeepL-first translation with LLM fallback.
pub async fn translate(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(req): Json<TranslateRequest>,
) -> ApiResult<Json<TranslateResponse>> {
    let ai = configured(&state)?;
    if req.text.trim().is_empty() {
        return Err(ApiError::bad_request("text must not be empty"));
    }
    if req.target_lang.trim().is_empty() {
        return Err(ApiError::bad_request("targetLang is required"));
    }
    let user_ai = user_ai(&state, &user).await;
    if ai.deepl_keys.is_empty()
        && ai.chat_providers.is_empty()
        && user_ai.is_empty()
    {
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "no translation provider is configured",
        ));
    }
    let out =
        tokio::task::spawn_blocking(move || run_translate(&ai, &req, &user_ai))
            .await
            .map_err(|e| {
                ApiError::internal(format!("ai translate task: {e}"))
            })?;
    out.map(Json).ok_or_else(|| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            "all translation providers failed",
        )
    })
}

/// Translate ONE word with its subtitle line as context, for `POST /v2/gloss`
/// (SV-40). Same provider chain as [`translate`]; `None` when every provider
/// fails, so one dead label never fails the whole line.
pub fn translate_in_context(
    ai: &AiState,
    user: &UserAi,
    text: &str,
    target_lang: &str,
    source_lang: &str,
    context: &str,
) -> Option<String> {
    run_translate(
        ai,
        &TranslateRequest {
            mode: TranslationMode::Gloss,
            text: text.to_string(),
            target_lang: target_lang.to_string(),
            source_lang: Some(source_lang.to_string()),
            context: Some(context.to_string()),
        },
        user,
    )
    .map(|r| r.text)
}

// ── Test double ──────────────────────────────────────────────────────────────
