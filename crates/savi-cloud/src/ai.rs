//! The cloud AI proxy suite — the ONE place API keys live (SV-16).
//!
//! Two endpoints, one shared "try providers in order, fall through on failure"
//! core:
//! - `POST /v2/ai/chat` — a generic LLM completion proxy. The daemon builds the
//!   prompt (card enrichment, in-context segmentation, word explanation) and
//!   POSTs the messages here; the cloud runs the multi-provider fallback chain
//!   with keys it holds and returns the completion. Clients hold no LLM key.
//! - `POST /v2/ai/translate` — text translation, DeepL first (multiple keys,
//!   quota-fallthrough on HTTP 456) then the LLM chain as a final fallback.
//!
//! The chat provider chain (OpenRouter → Gemini → Groq → Cerebras → OpenAI →
//! Anthropic) is lifted verbatim from the daemon's old `enrichment.rs` — that
//! module's own header predicted this move ("the provider chain would move
//! [to the server] unchanged"). Keys come from env (Secret Manager in prod),
//! same var names as before: `<PROVIDER>_API_KEY` / `SAVI_ANTHROPIC_API_KEY`,
//! models overridable via `SAVI_<PROVIDER>_MODEL`, DeepL via `DEEPL_API_KEYS`.
//!
//! Outbound HTTP sits behind the [`LlmTransport`] trait (mirroring
//! `google.rs::GoogleAuth`), so the fallback logic is unit-testable with a
//! [`FakeLlm`] and no network. The real [`UreqLlm`] uses blocking `ureq`, run
//! inside `tokio::task::spawn_blocking` like the rest of the crate.

mod configuration;
mod fake;
mod fallback;
mod handlers;
mod learning;
mod research;
mod translation;
mod transport;

pub use configuration::user_ai;
pub use fake::FakeLlm;
#[cfg(test)]
use fallback::translate_messages;
pub use fallback::{gloss_word, ChainFailure};
use fallback::{run_chat, run_translate};
pub use handlers::chat;
use handlers::configured;
use learning::strong_learning_chat;
pub use learning::{
    analyze_review, pick_targets, select_episode_discoveries,
    select_watch_line, STRONG_ANTHROPIC_MODEL, STRONG_GEMINI_MODEL,
    STRONG_OPENROUTER_MODEL,
};
use research::{parse_research_response, research_body};
pub use research::{research, ResearchResponse, ResearchSource};
use translation::{deepl_source, deepl_target, deepl_url};
pub use translation::{translate, translate_in_context};
use transport::openai_truncated;
pub use transport::UreqLlm;
#[cfg(test)]
use transport::{
    anthropic_body, anthropic_truncated, anthropic_usage, openai_body,
    openai_usage, parse_anthropic_completion, ANTHROPIC_CACHE_BREAKPOINTS,
};

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::AppState;
use crate::{savi_notice, savi_warn};
use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

// ── Provider defaults (ported from the daemon's enrichment.rs) ───────────────

const OPENROUTER_URL: &str = "https://openrouter.ai/api/v1/chat/completions";

const GEMINI_URL: &str =
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

const GROQ_URL: &str = "https://api.groq.com/openai/v1/chat/completions";

const CEREBRAS_URL: &str = "https://api.cerebras.ai/v1/chat/completions";

const OPENAI_URL: &str = "https://api.openai.com/v1/chat/completions";

const ANTHROPIC_URL: &str = "https://api.anthropic.com/v1/messages";

// Model ids ROT. Providers retire them, and a retired id is a hard 404 that no
// amount of falling through recovers from — when several go stale at once the
// whole chain dies and the only clue is four warnings scrolling past. That is
// exactly what happened on 2026-08-30, so two rules now apply here:
//
//   1. **Prefer a floating alias** where the provider publishes one
//      (`gemini-flash-latest`), because a pinned id is a dated id.
//   2. **Verify against the provider before changing one.** A model appearing
//      in `GET /v1/models` is NOT proof it can be called: `gemini-2.5-flash`
//      was still listed while returning "no longer available to new users".
//      Only a real completion counts.
const DEFAULT_OPENROUTER_MODELS: &[&str] = &["qwen/qwen-2.5-72b-instruct"];

/// The published alias, so this one stops going stale. Pinned ids here have
/// now rotted twice.
const DEFAULT_GEMINI_MODEL: &str = "gemini-flash-latest";

const DEFAULT_GROQ_MODEL: &str = "openai/gpt-oss-120b";

const DEFAULT_CEREBRAS_MODEL: &str = "gpt-oss-120b";

const DEFAULT_OPENAI_MODEL: &str = "gpt-4o-mini";

const DEFAULT_ANTHROPIC_MODEL: &str = "claude-haiku-4-5-20251001";

const TIMEOUT: Duration = Duration::from_secs(45);

// OpenRouter's default Qwen frequently stalls; a shorter leash falls through to
// the (free, reliable) Gemini fallback fast instead of burning the full budget.
const OPENROUTER_TIMEOUT: Duration = Duration::from_secs(25);

const DEEPL_TIMEOUT: Duration = Duration::from_secs(20);

/// Default completion budget when the caller omits `maxTokens`, and the hard
/// cap we clamp any request to.
///
/// The cap is a guard rail against a client asking for a 200k-token
/// completion, not a length control, and on a reasoning model it is not even
/// a budget for the ANSWER: `max_tokens` bounds thinking plus answer, so the
/// share the answer gets is whatever the model did not spend deliberating.
/// It was 4096, and the scene planner — the largest answer in the product at
/// ~900 tokens of JSON, and the hardest think — came back cut off mid-brief
/// with ~2000 tokens gone to reasoning. A cap that the biggest legitimate
/// caller has to sit exactly at is not a guard rail.
///
/// 8192 leaves that caller (6000) room to grow and still refuses anything
/// absurd. Raising it costs nothing by itself: every call is billed on what
/// it actually emits, and the callers' own constants are what decide that.
const DEFAULT_CHAT_MAX_TOKENS: u32 = 2048;

const MAX_TOKENS_CAP: u32 = 8192;

/// A gloss is a word or short phrase — a tight budget keeps the LLM fallback
/// cheap AND stops a chatty model from rambling a paragraph of senses instead
/// of answering with the translation (SV-12/13).
const TRANSLATE_MAX_TOKENS: u32 = 64;

/// How long a user's assembled chain is reused before it is rebuilt from the
/// `api_keys` table.
///
/// `/v2/gloss` runs roughly 900 times an episode, so rebuilding per call would
/// add that many SELECTs (plus a decrypt each) to the hot path for a value
/// that changes when the user edits a settings page. Adding or deleting a key
/// invalidates this user's entry immediately, so the TTL only bounds staleness
/// from a SIBLING Cloud Run instance's write — the same reasoning, and the
/// same window, as `deck_cache`.
const USER_CHAIN_TTL: Duration = Duration::from_secs(60);

const DEEPL_FREE_URL: &str = "https://api-free.deepl.com/v2/translate";

const DEEPL_PRO_URL: &str = "https://api.deepl.com/v2/translate";

// ── Wire types ───────────────────────────────────────────────────────────────

/// One chat message. Public because it appears in [`LlmTransport::chat`].
#[derive(Debug, Clone, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    /// End a prompt-cache prefix here.
    ///
    /// Set by the CLIENT, because only the client knows which prompts repeat:
    /// a scene's character and orchestrator prompts share a large stable head
    /// across every turn, while the planner runs once per scene and caching
    /// it would be a write nobody reads back (1.25x for nothing). Honoured
    /// where the provider has explicit caching (Anthropic); ignored where it
    /// is automatic (OpenAI) or absent. Additive: older clients omit it.
    #[serde(default)]
    pub cache: bool,
}

/// Which end of the provider chain to prefer. `fast` pulls Groq/Cerebras
/// (sub-second) to the front for interactive calls (segmentation, explanation,
/// translation fallback); `quality` keeps the configured order (OpenRouter's
/// Qwen first) for card enrichment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Profile {
    #[default]
    Quality,
    Fast,
    Learning,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    messages: Vec<ChatMessage>,
    #[serde(default)]
    max_tokens: Option<u32>,
    #[serde(default)]
    profile: Profile,
    /// What this call is FOR ("planner", "orchestrator", "character:agent").
    ///
    /// Never sent to a provider — it exists so a failure can say which call
    /// died. Without it, "every provider failed" is identical whether the
    /// scene could not be planned or one character could not answer, and those
    /// are very different problems. Free text from the client, so it is
    /// truncated and never trusted for anything but the message.
    #[serde(default)]
    label: Option<String>,
    /// Per-provider model for THIS call: `{"anthropic": "claude-sonnet-5"}`.
    ///
    /// The client's choice for a purpose the cloud knows nothing about —
    /// scene practice keeps its own model (`chat.model.<provider>` in the
    /// roaming settings) so a learner can run scenes on Sonnet, where the
    /// prompt cache works, and leave the everyday default on Haiku. Applied
    /// to whichever tier serves; a provider not named keeps its usual model.
    #[serde(default)]
    model: HashMap<String, String>,
}

impl ChatRequest {
    pub(crate) fn word_card(messages: Vec<ChatMessage>) -> Self {
        Self {
            messages,
            max_tokens: Some(4096),
            profile: Profile::Quality,
            label: Some("word-card".into()),
            model: HashMap::new(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatResponse {
    pub(crate) text: String,
    /// Which provider served it (for logging / debugging which key was used).
    pub(crate) provider: String,
    pub(crate) model: String,
    /// The provider stopped because it hit `maxTokens`, so `text` is cut
    /// mid-thought rather than finished. Callers that PERSIST a completion must
    /// not cache a truncated one — see the daemon's `explain_word`, where a
    /// cached fragment would otherwise be served for that word forever.
    pub(crate) truncated: bool,
    /// Token accounting from the serving provider, when it reported any.
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<Usage>,
}

/// One provider completion, plus why it stopped.
///
/// Truncation used to be invisible: the transport returned a bare `String`, so
/// a reply cut off at `max_tokens` was indistinguishable from a complete one
/// and flowed into on-disk caches unchallenged. Carrying the stop reason lets
/// callers tell "short because it finished" from "short because it ran out".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Completion {
    pub text: String,
    pub truncated: bool,
    /// What the provider said it billed, when it said. `None` for a provider
    /// or a fake that reports nothing.
    pub usage: Option<Usage>,
}

/// Token accounting as the provider reported it.
///
/// Surfaced because prompt caching is otherwise invisible: a `cache_control`
/// marker below the model's minimum prefix is silently ignored — no error,
/// nothing in the console — and it was, for every scene call on Haiku 4.5
/// (4096-token floor against a ~1300-token prefix) until someone looked. The
/// counts on the wire let a client record, per call, whether the cache was
/// read at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    /// Served from the prompt cache (Anthropic `cache_read_input_tokens`;
    /// OpenAI-compatible `prompt_tokens_details.cached_tokens`).
    pub cache_read_tokens: u64,
    /// Written to the prompt cache (Anthropic `cache_creation_input_tokens`;
    /// zero on providers that do not report writes).
    pub cache_write_tokens: u64,
}

impl Completion {
    /// A completion that ended on its own terms.
    pub fn finished(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            truncated: false,
            usage: None,
        }
    }

    /// A completion cut short by the token budget.
    pub fn truncated(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            truncated: true,
            usage: None,
        }
    }
}

/// The chain with the request's per-provider model choices applied — to the
/// user's OWN providers only. A provider the request does not name keeps the
/// model it had, and so does every one of savi's: the request is the client's
/// word, and savi's key runs the model savi configured, whatever it says.
fn with_models(
    chain: Vec<ChatProvider>,
    model: &HashMap<String, String>,
) -> Vec<ChatProvider> {
    if model.is_empty() {
        return chain;
    }
    chain
        .into_iter()
        .map(|mut p| {
            if !p.own {
                return p;
            }
            if let Some(m) = model
                .get(&p.name)
                .map(|m| m.trim())
                .filter(|m| !m.is_empty())
            {
                p.model = m.to_string();
            }
            p
        })
        .collect()
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum TranslationMode {
    #[default]
    Gloss,
    Sentence,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateRequest {
    #[serde(default)]
    mode: TranslationMode,
    text: String,
    /// e.g. "en", "es", "ja" — mapped to DeepL's uppercase codes.
    target_lang: String,
    #[serde(default)]
    source_lang: Option<String>,
    /// Additional context that influences the translation but is not itself
    /// translated — e.g. the full subtitle line (± neighbours) when glossing a
    /// single word (SV-12/SV-13). Passed to DeepL's `context` parameter (which
    /// is not billed) and woven into the LLM-fallback prompt. Absent → the
    /// context-free behaviour.
    #[serde(default)]
    context: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateResponse {
    text: String,
    /// "deepl" or "llm:<provider>".
    provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detected_source_lang: Option<String>,
}

// ── Transport seam ───────────────────────────────────────────────────────────

/// A configured LLM endpoint. Public because it is a [`LlmTransport::chat`]
/// argument (so tests can script the fake per provider).
#[derive(Debug, Clone)]
pub struct ChatProvider {
    pub name: String,
    /// `true` = Anthropic `/v1/messages` wire; `false` = OpenAI
    /// `chat/completions`.
    pub anthropic: bool,
    pub url: String,
    pub key: String,
    pub model: String,
    pub timeout: Duration,
    /// Send `reasoning_effort: "low"` on this provider (SV-10, 2026-08-30).
    ///
    /// Opt-in per provider rather than universal, because it is a real
    /// parameter on some APIs and an unknown field on others — and an unknown
    /// field is a 400 on the strict ones. Only set where it has been measured.
    pub low_reasoning: bool,
    /// Built from the user's OWN stored key, not savi's env.
    ///
    /// The one thing a model override is allowed to look at. A user's choice
    /// of model is a choice about what THEIR key pays for; applied to savi's
    /// key it let any logged-in user pick the model savi's account is billed
    /// for, by setting a learning or scene model and then deleting (or
    /// running dry) the key it was meant for.
    pub own: bool,
}

impl ChatProvider {
    /// Terse constructor for tests (url/key are irrelevant to a fake
    /// transport).
    pub fn new(
        name: impl Into<String>,
        anthropic: bool,
        model: impl Into<String>,
    ) -> Self {
        Self {
            name: name.into(),
            anthropic,
            url: String::new(),
            key: "test-key".into(),
            model: model.into(),
            timeout: Duration::from_secs(1),
            low_reasoning: false,
            own: false,
        }
    }

    /// The same, as if built from the user's own key. Tests only.
    pub fn own(
        name: impl Into<String>,
        anthropic: bool,
        model: impl Into<String>,
    ) -> Self {
        Self {
            own: true,
            ..Self::new(name, anthropic, model)
        }
    }
}

/// A DeepL translation result.
#[derive(Debug, Clone)]
pub struct DeeplResult {
    pub text: String,
    pub detected_source_lang: Option<String>,
}

/// A provider-call failure. `Status` carries the HTTP code so the fallback core
/// can tell a transient blip (retry) from a hard fail (fall through).
#[derive(Debug, thiserror::Error)]
pub enum LlmError {
    #[error("http {0}: {1}")]
    Status(u16, String),
    #[error("{0}")]
    Other(String),
}

impl LlmError {
    /// A momentary blip worth ONE retry: 429 (rate limit) or 5xx. NOT 456
    /// (DeepL quota exhausted) or 403 (bad key) — those never recover, so we
    /// fall straight through to the next key/provider.
    fn is_transient(&self) -> bool {
        matches!(self,
             LlmError::Status(s, _) if *s == 429 || (500..600).contains(s))
    }
}

/// The outbound-HTTP seam. `UreqLlm` is the real impl; `FakeLlm` the test
/// double (both public, mirroring `google.rs`).
pub trait LlmTransport: Send + Sync {
    /// Search-grounded research must never fall back to an ungrounded chat.
    fn research(
        &self,
        _provider: &ChatProvider,
        _messages: &[ChatMessage],
    ) -> Result<ResearchResponse, LlmError> {
        Err(LlmError::Other("research transport unavailable".into()))
    }

    /// One chat completion. `anthropic` on the provider selects the wire
    /// format.
    fn chat(
        &self,
        provider: &ChatProvider,
        messages: &[ChatMessage],
        max_tokens: u32,
    ) -> Result<Completion, LlmError>;

    /// One DeepL translate call to `url` with `key`. `context`, when present,
    /// influences the translation but is not itself translated.
    fn translate(
        &self,
        key: &str,
        url: &str,
        text: &str,
        target_lang: &str,
        source_lang: Option<&str>,
        context: Option<&str>,
        timeout: Duration,
    ) -> Result<DeeplResult, LlmError>;
}

/// One user's OWN provider credentials, assembled from the `api_keys` table.
///
/// Always tried BEFORE savi's env-configured chain (SV-10): if a user has gone
/// to the trouble of supplying a key, spending savi's first would be both
/// surprising and, for them, worse — their key is the one they chose the model
/// for. Empty for the overwhelmingly common user who has supplied none, which
/// is why every call site degrades to exactly the pre-SV-10 behaviour.
#[derive(Debug, Clone, Default)]
pub struct UserAi {
    /// Chat providers in the order the user added them (oldest first).
    pub chat: Vec<ChatProvider>,
    /// DeepL keys, tried ahead of savi's for the same reason.
    pub deepl: Vec<String>,
    /// The user's choice of model for the STRONG chain, per provider
    /// (`ai.learningModel.<provider>`). Separate from `ai.model.<provider>`,
    /// which governs the fast/quality paths: a learner may well want Haiku for
    /// every scene beat and Opus for the cards the scene produces. Applied to
    /// THEIR keys only: on savi's key the strong chain runs savi's model, or a
    /// learner could choose what savi's account pays for (see
    /// [`ChatProvider::own`]).
    pub learning_models: HashMap<String, String>,
}

impl UserAi {
    pub fn is_empty(&self) -> bool {
        self.chat.is_empty() && self.deepl.is_empty()
    }
}

/// The AI proxy config, present only when at least one provider is configured
/// (`AppState.ai = None` → every /v2/ai route answers 501).
pub struct AiState {
    /// Chat providers in fallback order (only those with a key present).
    chat_providers: Vec<ChatProvider>,
    /// DeepL keys in order; a quota-exhausted key falls through to the next.
    deepl_keys: Vec<String>,
    transport: Arc<dyn LlmTransport>,
    /// Per-user assembled chains, rebuilt after [`USER_CHAIN_TTL`]. Holds
    /// decrypted keys in memory, which is no wider than the request that is
    /// about to spend them.
    user_chains: Mutex<HashMap<String, (Instant, UserAi)>>,
}

#[cfg(test)]
mod research_tests;
#[cfg(test)]
mod review_failure_tests;
#[cfg(test)]
mod tests;
