use super::{
    configured, openai_truncated, ApiError, ApiResult, AppState, Arc, AuthUser,
    ChatMessage, ChatProvider, ChatRequest, Json, LlmError, Serialize, State,
    StatusCode,
};

/// Research sources come from the provider's search annotations, not
/// model-written URLs.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ResearchSource {
    pub url: String,
    pub title: String,
    /// Provider-returned search excerpt. Never synthesized from model prose.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ResearchResponse {
    pub text: String,
    pub truncated: bool,
    pub sources: Vec<ResearchSource>,
}

pub(super) fn research_body(
    p: &ChatProvider,
    messages: &[ChatMessage],
) -> serde_json::Value {
    let mut messages: Vec<_> = messages
        .iter()
        .map(|m| serde_json::json!({"role":m.role,"content":m.content}))
        .collect();
    messages.insert(
        0,
        serde_json::json!({"role":"system","content":"Write a \
         concise research report from the web search results supplied with \
          this \
         request. The report is displayed as plain text: use at most three \
         short paragraphs, with no Markdown tables, headings, formatting \
         markers, or HTML. Start with the answer to the specific question, \
          then \
         supporting evidence and uncertainty. Cite the source of each factual \
         claim and distinguish missing information from disagreement between \
         sources. Do not emit tool calls, search commands, or tool markup. If \
         the results do not establish an answer, explain that uncertainty."}),
    );
    serde_json::json!({"model":p.model,"max_tokens":2000,
        "plugins":[{"id":"web","engine":"exa","max_results":5}],
        "messages":messages})
}

pub(super) fn parse_research_response(
    body: &serde_json::Value,
) -> Result<ResearchResponse, LlmError> {
    let message = &body["choices"][0]["message"];
    let text = message["content"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| LlmError::Other("empty research response".into()))?
        .to_string();
    if message["tool_calls"]
        .as_array()
        .is_some_and(|calls| !calls.is_empty())
        || !message["function_call"].is_null()
        || ["<|tool_call", "<tool_call", "<function="]
            .iter()
            .any(|marker| text.contains(marker))
    {
        return Err(LlmError::Other(
            "research returned an unexecuted tool call".into(),
        ));
    }
    let mut sources = Vec::new();
    if let Some(annotations) = message["annotations"].as_array() {
        for a in annotations {
            if a["type"] != "url_citation" {
                continue;
            }
            let citation = &a["url_citation"];
            let Some(url) = citation["url"].as_str().filter(|u| {
                u.starts_with("https://")
                    && !u.chars().any(char::is_control)
                    && u.len() <= 2048
            }) else {
                continue;
            };
            if sources.iter().any(|s: &ResearchSource| s.url == url) {
                continue;
            }
            sources.push(ResearchSource {
                url: url.into(),
                title: citation["title"]
                    .as_str()
                    .unwrap_or("Research source")
                    .chars()
                    .take(200)
                    .collect(),
                content: citation["content"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.chars().take(6000).collect()),
            });
            if sources.len() == 5 {
                break;
            }
        }
    }
    Ok(ResearchResponse {
        text,
        truncated: openai_truncated(body),
        sources,
    })
}

/// `POST /v2/ai/research`: bounded web research using the configured OpenRouter
/// key. Ordinary chat/translation and their fallback chains are unchanged.
pub async fn research(
    State(state): State<Arc<AppState>>,
    AuthUser(_user): AuthUser,
    Json(req): Json<ChatRequest>,
) -> ApiResult<Json<ResearchResponse>> {
    if req.messages.is_empty()
        || req.messages.len() > 4
        || req.messages.iter().map(|m| m.content.len()).sum::<usize>() > 60_000
        || req
            .messages
            .iter()
            .any(|m| !["user", "system"].contains(&m.role.as_str()))
    {
        return Err(ApiError::bad_request(
            "research requires 1-4 user/system \
             messages totaling at most 60000 bytes",
        ));
    }
    let ai = configured(&state)?;
    let provider = ai
        .chat_providers
        .iter()
        .find(|p| p.name == "openrouter")
        .cloned()
        .ok_or_else(|| {
            ApiError::not_implemented(
                "Web research needs a \
             configured OpenRouter key. Catalog matching is still available.",
            )
        })?;
    tokio::task::spawn_blocking(move || {
        ai.transport.research(&provider, &req.messages)
    })
    .await
    .map_err(|_| ApiError::internal("research task failed"))?
    .map(Json)
    .map_err(|_| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            "Web research failed. Try again.",
        )
    })
}
