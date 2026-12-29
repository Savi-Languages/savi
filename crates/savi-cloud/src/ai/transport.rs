use super::{
    chat, parse_research_response, research, research_body, translate,
    ChatMessage, ChatProvider, Completion, DeeplResult, Duration, LlmError,
    LlmTransport, ResearchResponse, Usage, DEFAULT_CHAT_MAX_TOKENS, OPENAI_URL,
};

/// Anthropic's `usage` block.
pub(super) fn anthropic_usage(resp: &serde_json::Value) -> Option<Usage> {
    let u = resp.get("usage")?;
    let n = |k: &str| u.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
    Some(Usage {
        input_tokens: n("input_tokens"),
        output_tokens: n("output_tokens"),
        cache_read_tokens: n("cache_read_input_tokens"),
        cache_write_tokens: n("cache_creation_input_tokens"),
    })
}

/// The OpenAI-compatible `usage` block. Cached tokens live under
/// `prompt_tokens_details.cached_tokens` where the provider reports them.
pub(super) fn openai_usage(resp: &serde_json::Value) -> Option<Usage> {
    let u = resp.get("usage")?;
    let n = |k: &str| u.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
    Some(Usage {
        input_tokens: n("prompt_tokens"),
        output_tokens: n("completion_tokens"),
        cache_read_tokens: u
            .get("prompt_tokens_details")
            .and_then(|d| d.get("cached_tokens"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        cache_write_tokens: 0,
    })
}

/// The real transport: blocking `ureq`. Callers wrap in `spawn_blocking`.
pub struct UreqLlm;

impl LlmTransport for UreqLlm {
    fn research(
        &self,
        p: &ChatProvider,
        messages: &[ChatMessage],
    ) -> Result<ResearchResponse, LlmError> {
        let req = ureq::post(&p.url)
            .timeout(Duration::from_secs(50))
            .set("authorization", &format!("Bearer {}", p.key))
            .set("content-type", "application/json");
        parse_research_response(&send_json(req, research_body(p, messages))?)
    }

    fn chat(
        &self,
        p: &ChatProvider,
        messages: &[ChatMessage],
        max_tokens: u32,
    ) -> Result<Completion, LlmError> {
        if p.anthropic {
            call_anthropic(p, messages, max_tokens)
        } else {
            call_openai(p, messages, max_tokens)
        }
    }

    fn translate(
        &self,
        key: &str,
        url: &str,
        text: &str,
        target_lang: &str,
        source_lang: Option<&str>,
        context: Option<&str>,
        timeout: Duration,
    ) -> Result<DeeplResult, LlmError> {
        let mut body =
            serde_json::json!({ "text": [text], "target_lang": target_lang });
        if let Some(src) = source_lang {
            body["source_lang"] = serde_json::json!(src);
        }
        // DeepL's `context` influences the translation but is not itself
        // translated or billed —
        // https://developers.deepl.com/docs/api-reference/translate.
        if let Some(ctx) = context.filter(|c| !c.trim().is_empty()) {
            body["context"] = serde_json::json!(ctx);
        }
        let req = ureq::post(url)
            .timeout(timeout)
            .set("authorization", &format!("DeepL-Auth-Key {key}"))
            .set("content-type", "application/json");
        let resp = send_json(req, body)?;
        let translated = resp["translations"][0]["text"]
            .as_str()
            .ok_or_else(|| LlmError::Other(snippet("deepl", &resp)))?
            .to_string();
        let detected = resp["translations"][0]["detected_source_language"]
            .as_str()
            .map(str::to_string);
        Ok(DeeplResult {
            text: translated,
            detected_source_lang: detected,
        })
    }
}

/// The OpenAI-wire request body. Split out so the one field that is not
/// obvious — `reasoning_effort` — is assertable without a network call.
pub(super) fn openai_body(
    p: &ChatProvider,
    msgs: Vec<serde_json::Value>,
    max_tokens: u32,
) -> serde_json::Value {
    let mut body = serde_json::json!({ "model": p.model,
         "max_tokens": max_tokens,
         "messages": msgs });
    if p.url == OPENAI_URL {
        // OpenAI's own API rejects `max_tokens` on its reasoning models
        // (`o4-mini`, offered in settings) and accepts the newer name on every
        // model, so a user's OpenAI key failed every call and fell through
        // to savi's without a word. The OpenAI-COMPATIBLE providers keep the
        // old name: not all of them know the new one.
        let budget = body["max_tokens"].take();
        body.as_object_mut()
            .expect("an object")
            .remove("max_tokens");
        body["max_completion_tokens"] = budget;
    }
    if p.low_reasoning {
        // `max_tokens` bounds reasoning AND answer on a thinking model, so a
        // tight ceiling does not shorten the reply — it randomly deletes it.
        // Capping the thinking is the part that actually helps, and a beat in
        // a roleplay scene needs a short line in character, not deliberation.
        body["reasoning_effort"] = serde_json::json!("low");
    }
    if p.name.starts_with("review-analysis-") {
        body["response_format"] = serde_json::json!({
            "type": "json_schema",
            "json_schema": {
                "name": "review_analysis",
                "strict": true,
                "schema": crate::review_pipeline::output_schema(),
            },
        });
    }
    // Watch-review providers (SV-49) want a JSON object and moderate reasoning.
    if p.name.starts_with("watch-review-") {
        body["response_format"] = serde_json::json!({ "type": "json_object" });
        body["reasoning_effort"] = serde_json::json!("medium");
    }
    body
}

/// OpenAI `chat/completions` wire (OpenRouter, Gemini-compat, Groq, Cerebras,
/// OpenAI).
fn call_openai(
    p: &ChatProvider,
    messages: &[ChatMessage],
    max_tokens: u32,
) -> Result<Completion, LlmError> {
    let msgs: Vec<_> = messages
        .iter()
        .map(|m| serde_json::json!({ "role": m.role, "content": m.content }))
        .collect();
    let body = openai_body(p, msgs, max_tokens);
    let req = ureq::post(&p.url)
        .timeout(p.timeout)
        .set("authorization", &format!("Bearer {}", p.key))
        .set("content-type", "application/json");
    let resp = send_json(req, body)?;
    let text = resp["choices"][0]["message"]["content"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| LlmError::Other(snippet(&p.name, &resp)))?;
    Ok(Completion {
        text,
        truncated: openai_truncated(&resp),
        usage: openai_usage(&resp),
    })
}

/// Anthropic `/v1/messages` wire — system messages go in a top-level `system`
/// field, not the `messages` array.
/// Anthropic allows this many `cache_control` markers per request. A client
/// that marks more is not an error worth failing a turn over; the extras are
/// simply not markers.
pub(super) const ANTHROPIC_CACHE_BREAKPOINTS: usize = 4;

/// The Messages API body.
///
/// Content goes as text BLOCKS rather than strings, because that is the only
/// shape a `cache_control` marker can sit on. A marked block ends a cacheable
/// prefix: everything up to and including it — earlier system blocks, then
/// earlier messages, in order — is read from cache on the next call that
/// starts the same way. Below the model's minimum prefix length the marker is
/// ignored at no cost, so marking is never worse than not marking.
///
/// Factored out of the transport so the shape can be asserted without HTTP.
pub(super) fn anthropic_body(
    p: &ChatProvider,
    messages: &[ChatMessage],
    max_tokens: u32,
) -> serde_json::Value {
    let mut breakpoints = 0usize;
    let mut block = |m: &ChatMessage| {
        let mut b = serde_json::json!({ "type": "text", "text": m.content });
        if m.cache && breakpoints < ANTHROPIC_CACHE_BREAKPOINTS {
            breakpoints += 1;
            b["cache_control"] = serde_json::json!({ "type": "ephemeral" });
        }
        b
    };
    let system: Vec<_> = messages
        .iter()
        .filter(|m| m.role == "system")
        .map(&mut block)
        .collect();
    let msgs: Vec<_> = messages
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| serde_json::json!({ "role": m.role, "content": [block(m)] }))
        .collect();
    let mut body = serde_json::json!({ "model": p.model,
         "max_tokens": max_tokens,
         "messages": msgs });
    if !system.is_empty() {
        body["system"] = serde_json::Value::Array(system);
    }
    if p.name.starts_with("review-analysis-") {
        body["output_config"] = serde_json::json!({
            "format": {
                "type": "json_schema",
                "schema": crate::review_pipeline::output_schema(),
            },
        });
    }
    if max_tokens <= DEFAULT_CHAT_MAX_TOKENS
        && anthropic_thinks_by_default(&p.model)
    {
        // The Anthropic side of `low_reasoning`. These models think when no
        // `thinking` is sent, and `max_tokens` bounds thinking plus answer:
        // a scene beat on the default budget came back as thinking blocks
        // and no text at all. Effort is the only lever some of them accept
        // (disabling thinking is a 400 on Opus 5.5 and Sonnet 5.5). Calls
        // that asked for more room, like the planner, keep the default.
        body["output_config"] = serde_json::json!({ "effort": "low" });
    }
    body
}

/// Claude models that think when the request omits `thinking`, and accept
/// `output_config.effort`. Haiku 4.5 and older do neither, and reject effort.
fn anthropic_thinks_by_default(model: &str) -> bool {
    [
        "claude-opus-5",
        "claude-sonnet-5",
        "claude-haiku-5",
        "claude-fable-",
        "claude-mythos-",
    ]
    .iter()
    .any(|family| model.starts_with(family))
}

fn call_anthropic(
    p: &ChatProvider,
    messages: &[ChatMessage],
    max_tokens: u32,
) -> Result<Completion, LlmError> {
    let body = anthropic_body(p, messages, max_tokens);
    let req = ureq::post(&p.url)
        .timeout(p.timeout)
        .set("x-api-key", &p.key)
        .set("anthropic-version", "2023-06-01")
        .set("content-type", "application/json");
    let resp = send_json(req, body)?;
    parse_anthropic_completion(&resp)
}

pub(super) fn parse_anthropic_completion(
    resp: &serde_json::Value,
) -> Result<Completion, LlmError> {
    // Reasoning-enabled models can place thinking blocks before the answer.
    // Only visible text belongs in the completion; never return reasoning or
    // signatures to callers or include the raw response in error messages.
    let text = resp["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("");
    if text.trim().is_empty() {
        // The stop reason is the whole diagnosis: `max_tokens` means thinking
        // spent the budget, `refusal` a safety decline. Without it every case
        // read the same in the log.
        let why = resp["stop_reason"].as_str().unwrap_or("unknown");
        return Err(LlmError::Other(format!(
            "Anthropic response has no answer text (stop_reason: {why})"
        )));
    }
    Ok(Completion {
        text,
        truncated: anthropic_truncated(resp),
        usage: anthropic_usage(resp),
    })
}

/// Did an OpenAI-compatible reply stop because it hit the token ceiling?
///
/// A missing or unrecognized `finish_reason` reads as finished. Guessing the
/// other way would discard good answers from providers that omit the field —
/// the cost of a false negative (one uncached explanation) is far below the
/// cost of a false positive (never caching anything).
pub(super) fn openai_truncated(resp: &serde_json::Value) -> bool {
    resp["choices"][0]["finish_reason"].as_str() == Some("length")
}

/// Anthropic's equivalent: `stop_reason: "max_tokens"`.
pub(super) fn anthropic_truncated(resp: &serde_json::Value) -> bool {
    resp["stop_reason"].as_str() == Some("max_tokens")
}

/// Send a JSON body and parse a JSON reply, mapping a non-2xx into
/// `LlmError::Status` (so the fallback core sees the code) and a
/// transport/parse failure into `LlmError::Other`.
fn send_json(
    req: ureq::Request,
    body: serde_json::Value,
) -> Result<serde_json::Value, LlmError> {
    match req.send_json(body) {
        Ok(resp) => {
            resp.into_json().map_err(|e| LlmError::Other(e.to_string()))
        }
        Err(ureq::Error::Status(code, resp)) => {
            let body = resp.into_string().unwrap_or_default();
            Err(LlmError::Status(code, body.chars().take(200).collect()))
        }
        Err(ureq::Error::Transport(t)) => Err(LlmError::Other(t.to_string())),
    }
}

fn snippet(who: &str, resp: &serde_json::Value) -> String {
    let s: String = resp.to_string().chars().take(200).collect();
    format!("{who}: no usable text in response: {s}")
}

// ── State ────────────────────────────────────────────────────────────────────
