use super::{
    chat, deepl_source, deepl_target, deepl_url, savi_warn, AiState,
    ChatMessage, ChatProvider, ChatResponse, LlmError, LlmTransport, Profile,
    TranslateRequest, TranslateResponse, TranslationMode, UserAi,
    DEEPL_TIMEOUT, TRANSLATE_MAX_TOKENS,
};

/// Try `f` once, retrying a single time on a transient error (429/5xx).
/// `Err` means "give up on this provider" — and carries WHY, so the caller can
/// report it rather than reducing four different failures to one silence.
fn with_retry<T>(f: impl Fn() -> Result<T, LlmError>) -> Result<T, LlmError> {
    let mut last = LlmError::Other("no attempt made".into());
    for attempt in 0..2 {
        match f() {
            Ok(v) => return Ok(v),
            Err(e) => {
                savi_warn!("ai: {e}");
                let transient = e.is_transient();
                last = e;
                if attempt == 0 && transient {
                    continue;
                }
                break;
            }
        }
    }
    Err(last)
}

/// Why the whole chain failed — one line per provider.
///
/// Exists because the alternative is what shipped first: every failure
/// collapsed into `None`, the handler answered a bare "all AI providers
/// failed", and the actual cause (three stale model ids, one depleted account)
/// was only visible by reading server warnings. An operator reading a 502
/// should not have to go and correlate logs to learn that a model id rotted.
#[derive(Debug, Default)]
pub struct ChainFailure {
    /// `(provider, model, reason)`, in the order they were tried.
    pub attempts: Vec<(String, String, String)>,
    /// How many of those were on SAVI's keys rather than the user's own.
    pub savi_attempts: usize,
}

impl ChainFailure {
    /// A single line naming every provider and what it said.
    ///
    /// Reasons come from provider error bodies, which are already truncated to
    /// 200 characters upstream and never contain our key — the key travels in
    /// a header, and no provider echoes it back.
    pub fn summary(&self) -> String {
        if self.attempts.is_empty() {
            return "no chat provider is configured".into();
        }
        let parts: Vec<String> = self
            .attempts
            .iter()
            .map(|(provider, model, reason)| {
                format!("{provider} ({model}): {reason}")
            })
            .collect();
        format!("every provider failed: {}", parts.join("; "))
    }

    /// True when EVERY provider rejected the model itself rather than failing
    /// to serve it. That is a configuration fault, not an outage, and it is
    /// worth saying so in as many words: the fix is a model id, not a retry.
    pub fn all_model_errors(&self) -> bool {
        self.cause_code() == "ai_model_unavailable"
    }

    /// WHY the chain failed, as a code a client can act on.
    ///
    /// "every AI provider refused or failed" restates what the learner just
    /// watched happen. "every stored key is out of credit" says what to do
    /// about it. The cause is the informative level, so it is the one that
    /// becomes the code; the providers' own words stay in [`summary`] for the
    /// traceback, and the HTTP status stays beside them.
    ///
    /// **Only claimed when every attempt agrees.** One key out of credit and
    /// another rate limited is not "out of credit", and saying so would send
    /// an operator to the wrong page. Mixed causes stay `ai_chain_failed`,
    /// whose summary names each provider separately.
    ///
    /// The body decides before the status does, because the two disagree in
    /// practice: OpenAI reports billing exhaustion as a 429, which is also
    /// its rate-limit status.
    pub fn cause_code(&self) -> &'static str {
        if self.attempts.is_empty() {
            return "ai_not_configured";
        }
        let mut agreed: Option<&'static str> = None;
        for (_, _, reason) in &self.attempts {
            let code = classify_provider_failure(&reason.to_ascii_lowercase());
            match agreed {
                None => agreed = Some(code),
                Some(prev) if prev == code => {}
                Some(_) => return "ai_chain_failed",
            }
        }
        let code = agreed.unwrap_or("ai_chain_failed");
        // Every failure was on savi's own keys: "top up your stored key" and
        // "replace your stored key" send the learner to fix something that is
        // not theirs, and that they may not even have.
        let all_savi = self.savi_attempts == self.attempts.len();
        if all_savi && matches!(code, "ai_credit_exhausted" | "ai_key_rejected")
        {
            return "ai_service_unavailable";
        }
        code
    }
}

/// One provider's failure, as a cause rather than a status.
///
/// Matched on the lowercased `"http <status>: <body>"` string the chain
/// records. Keyword lists are a trap in general — see `prompt/shape.ts` for
/// where this repo refuses them — but these are machine-generated error codes
/// from six known providers, not natural language, and each one maps to a
/// different thing for the operator to do.
fn classify_provider_failure(reason: &str) -> &'static str {
    let has = |needles: &[&str]| needles.iter().any(|n| reason.contains(n));

    // Billing first: OpenAI sends it as a 429, the same status as a rate
    // limit, so the status alone would call an empty account "too busy".
    if has(&[
        "insufficient_quota",
        "credit balance",
        "billing",
        "exceeded your current quota",
        "payment required",
        "http 402",
    ]) {
        return "ai_credit_exhausted";
    }
    if has(&[
        "invalid_api_key",
        "invalid x-api-key",
        "incorrect api key",
        "authentication_error",
        "unauthorized",
        "http 401",
        "http 403",
    ]) {
        return "ai_key_rejected";
    }
    if has(&[
        "context_length",
        "maximum context",
        "too long",
        "too many tokens",
        "context window",
    ]) {
        return "ai_context_too_long";
    }
    if has(&[
        "model_not_found",
        "no longer available",
        "does not exist",
        "http 404",
    ]) {
        return "ai_model_unavailable";
    }
    if has(&["rate_limit", "rate limit", "http 429"]) {
        return "ai_rate_limited";
    }
    if has(&["overloaded", "timed out", "timeout", "connection", "http 5"]) {
        return "ai_provider_down";
    }
    "ai_chain_failed"
}

/// Run the chat chain: first provider that returns non-empty text wins.
pub(super) fn run_chat(
    transport: &dyn LlmTransport,
    providers: &[ChatProvider],
    messages: &[ChatMessage],
    max_tokens: u32,
) -> Result<ChatResponse, ChainFailure> {
    let mut failure = ChainFailure::default();
    for p in providers {
        let completion =
            match with_retry(|| transport.chat(p, messages, max_tokens)) {
                Ok(c) => c,
                Err(e) => {
                    failure.savi_attempts += usize::from(!p.own);
                    failure.attempts.push((
                        p.name.clone(),
                        p.model.clone(),
                        e.to_string(),
                    ));
                    continue;
                }
            };
        {
            let text = completion.text.trim().to_string();
            if !text.is_empty() {
                // A truncated reply is still returned — a cut-off answer beats
                // none — but the flag rides along so callers can decline to
                // cache it. Falling through to the next provider instead would
                // be wrong: the ceiling is ours, so every provider would hit
                // it.
                return Ok(ChatResponse {
                    text,
                    provider: p.name.clone(),
                    model: p.model.clone(),
                    truncated: completion.truncated,
                    usage: completion.usage,
                });
            }
            if completion.truncated {
                // Empty AND truncated: the whole budget went to reasoning
                // tokens before any answer was emitted.
                //
                // This used to abort the chain, on the reasoning that "the
                // ceiling is ours, so the next provider has nothing better to
                // offer". That was wrong, and 2026-08-30 showed why: whether
                // the budget is enough depends on how much the MODEL thinks,
                // not on the ceiling alone. The next provider may not be a
                // reasoning model at all and will answer inside the same
                // budget. Falling through costs one more call in the bad case
                // and rescues the turn in the good one.
                failure.savi_attempts += usize::from(!p.own);
                failure.attempts.push((
                    p.name.clone(),
                    p.model.clone(),
                    "spent the whole token budget on reasoning and emitted no \
                         answer"
                        .into(),
                ));
                continue;
            }
            // Empty but NOT truncated: the provider answered with nothing at
            // all. Worth recording as its own reason — it is a different fault
            // from a refusal, and silently trying the next one is what made
            // the original failure so hard to read.
            failure.savi_attempts += usize::from(!p.own);
            failure.attempts.push((
                p.name.clone(),
                p.model.clone(),
                "returned an empty reply".into(),
            ));
        }
    }
    Err(failure)
}

/// Run the translate chain: DeepL keys in order (quota/hard-fail → next key),
/// then the LLM chain as a final fallback.
pub(super) fn run_translate(
    ai: &AiState,
    req: &TranslateRequest,
    user: &UserAi,
) -> Option<TranslateResponse> {
    let target = deepl_target(&req.target_lang);
    let source = req.source_lang.as_deref().map(deepl_source);
    // The user's own DeepL keys first, then savi's — same promise as the chat
    // chain, and the quota-fallthrough loop is identical either way.
    for key in user.deepl.iter().chain(ai.deepl_keys.iter()) {
        let url = deepl_url(key);
        let out = with_retry(|| {
            ai.transport.translate(
                key,
                url,
                &req.text,
                &target,
                source.as_deref(),
                req.context.as_deref(),
                DEEPL_TIMEOUT,
            )
        });
        if let Ok(r) = out {
            return Some(TranslateResponse {
                text: r.text,
                provider: "deepl".into(),
                detected_source_lang: r.detected_source_lang,
            });
        }
    }
    // LLM fallback — translation is short + interactive, so prefer fast
    // providers.
    let messages = translate_messages(
        req.mode,
        &req.text,
        &req.target_lang,
        req.source_lang.as_deref(),
        req.context.as_deref(),
    );
    let chat = run_chat(
        ai.transport.as_ref(),
        &ai.ordered_with(user, Profile::Fast),
        &messages,
        match req.mode {
            TranslationMode::Gloss => TRANSLATE_MAX_TOKENS,
            TranslationMode::Sentence => 1024,
        },
    )
    // A translation that cannot be produced is a missing LABEL, never
    // an error — the gloss decision still stands and the word renders
    // plain. The chain's reasons are already in the log.
    .ok()?;
    if req.mode == TranslationMode::Sentence && chat.truncated {
        return None;
    }
    Some(TranslateResponse {
        text: chat.text,
        provider: format!("llm:{}", chat.provider),
        detected_source_lang: None,
    })
}

/// SV-20 fallback gloss: a short English label for a single word with no
/// stored gloss history (context-free v1 — the encounter's line text is not
/// stored in the cloud; see docs/learning/review-algorithm.md → Future work).
/// Runs the same DeepL-first chain as `/v2/ai/translate`. Blocking — call from
/// `spawn_blocking`.
pub fn gloss_word(
    ai: &AiState,
    user: &UserAi,
    source_lang: &str,
    word: &str,
) -> Option<String> {
    let req = TranslateRequest {
        mode: TranslationMode::Gloss,
        text: word.to_string(),
        target_lang: "en".to_string(),
        source_lang: Some(source_lang.to_string()),
        context: None,
    };
    run_translate(ai, &req, user)
        .map(|r| r.text.trim().to_string())
        .filter(|t| !t.is_empty())
}

pub(super) fn translate_messages(
    mode: TranslationMode,
    text: &str,
    target_lang: &str,
    source_lang: Option<&str>,
    context: Option<&str>,
) -> Vec<ChatMessage> {
    let from = source_lang
        .map(|s| format!(" from {s}"))
        .unwrap_or_default();
    // When present, the context disambiguates the sense (e.g. a word inside its
    // sentence) but must NOT itself be translated — mirror DeepL's `context`.
    let user = match context.map(str::trim).filter(|c| !c.is_empty()) {
        Some(ctx) => format!(
            "Translate the following{from} into {target_lang}. Use the context \
             only to choose the \
             correct sense — translate ONLY the target text, not the \
              context.\n\n\
             Context: {ctx}\n\nTarget text: {text}"
        ),
        None => format!(
            "Translate the following{from} into \
             {target_lang}:\n\n{text}"
        ),
    };
    vec![
        ChatMessage {
            role: "system".into(),
            content: match mode {
                TranslationMode::Gloss => {
                    "You are a professional translator \
                    producing a SHORT gloss label. Reply with \
                      ONLY the translation of the target text — the single \
                       word or short phrase \
                      itself, nothing else. No explanation, no alternatives, \
                       no notes, no quotes. \
                      If several senses exist, pick the one that best fits the \
                       context and give \
                      just that. Never write a sentence about the word."
                }
                TranslationMode::Sentence => {
                    "Translate the entire target \
                    sentence naturally. Use the surrounding dialogue to \
                    resolve speakers, omitted subjects, \
                    tone, and ambiguous words. Translate only the target. \
                    Preserve a fragment when the speaker trails off. Return \
                    only the translation."
                }
            }
            .into(),
            cache: false,
        },
        ChatMessage {
            role: "user".into(),
            content: user,
            cache: false,
        },
    ]
}
