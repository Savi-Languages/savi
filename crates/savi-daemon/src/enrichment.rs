//! Optional AI card enrichment (Lesson 2), modelled on Ondoku's `generateCard`.
//!
//! A *pure enhancement layer* over the offline dictionary card. The daemon
//! builds the prompt (card back, episode gist, in-context segmentation, word
//! explanation) and asks the **cloud AI proxy** (`POST /v2/ai/chat`) for the
//! completion, then caches the result on disk so the same card never costs two
//! calls. When the caller isn't signed in (no JWT to relay) or the cloud can't
//! answer, the card falls back to the dictionary data. Nothing here is ever a
//! hard dependency.
//!
//! ## Where the keys live (SV-16)
//!
//! The multi-provider fallback chain (OpenRouter → Gemini → Groq → Cerebras →
//! OpenAI → Anthropic) and every API key moved to `savi-cloud` — this module no
//! longer reads any local key. The daemon relays the caller's Supabase JWT (the
//! same one it already verified on the inbound request) to the cloud, which
//! holds the keys and runs the chain. `profile` picks the cloud's ordering:
//! `"fast"` (Groq/Cerebras first) for the interactive segment/explain calls,
//! `"quality"` (Qwen first) for card enrichment + the episode gist.

mod card_enrichment;
mod explanation;
mod gist;
mod segmentation;
mod selection;

pub use card_enrichment::enrich;
pub(crate) use card_enrichment::regenerate;
use card_enrichment::{cache_key, read_cache, write_cache, MAX_TOKENS};
pub use explanation::explain_word;
pub use gist::episode_gist;
use gist::{condense_transcript, MAX_TRANSCRIPT_CHARS};
use segmentation::{
    build_segment_prompt, parse_segmentation, read_segment_cache,
    segment_cache_key, write_segment_cache,
};
pub use segmentation::{segment_line, SegmentChunk};
pub(crate) use selection::Selection;

use std::path::Path;

use std::time::Duration;

use crate::annotate::{
    annotate_line, caption_substitutions, contains_kanji, kata_to_hira,
    reconcile_surfaces, RawChunk,
};

use crate::card::CardEnrichment;

use savi_core::analyzer::Analyzer;

use savi_study::enrichment::{model_json, parse_enrichment};

// The cloud fans out to several providers (each with its own per-call timeout)
// behind one request, so give the whole chain generous headroom before we give
// up and fall back to the dictionary/rule-based path.
const CLOUD_TIMEOUT: Duration = Duration::from_secs(90);

/// Where to reach the cloud AI proxy, plus the caller's bearer to relay. The
/// daemon holds no key (SV-16) — it forwards the Supabase JWT it already
/// verified on the inbound request; the cloud holds the keys and runs the
/// chain.
pub struct Cloud<'a> {
    /// Cloud base URL, e.g. `https://savi.tianxiaocao.com` (no trailing `/v2`).
    pub base_url: &'a str,
    /// The caller's Supabase access token. Empty for a LAN-token-only caller —
    /// then AI is unavailable and every entry point returns `None`.
    pub jwt: &'a str,
}

/// Wrap a single prompt string as one user-role message for `/v2/ai/chat`.
fn user_message(prompt: &str) -> Vec<serde_json::Value> {
    vec![serde_json::json!({ "role": "user", "content": prompt })]
}

/// A cloud completion plus whether the provider cut it off at the token
/// ceiling.
///
/// The flag matters only to callers that PERSIST the text. A truncated reply is
/// still worth showing — a cut-off answer beats none — but caching one turns a
/// transient budget overrun into a permanent wrong answer.
struct CloudReply {
    text: String,
    truncated: bool,
}

/// Ask the cloud AI proxy for a completion, relaying the caller's JWT. Returns
/// the reply, or `None` on any failure (no JWT, no cloud, network, non-2xx, or
/// a reply without non-empty `text`) — the caller then falls back. The cloud
/// runs the multi-provider chain internally; `profile` is `"fast"`/`"quality"`.
fn call_cloud(
    cloud: &Cloud,
    messages: Vec<serde_json::Value>,
    max_tokens: u32,
    profile: &str,
) -> Option<CloudReply> {
    if cloud.jwt.is_empty() || cloud.base_url.is_empty() {
        return None; // LAN-token caller (not signed in) or no cloud → AI off
    }
    let url = format!("{}/v2/ai/chat", cloud.base_url.trim_end_matches('/'));
    let body = serde_json::json!({ "messages": messages,
         "maxTokens": max_tokens,
         "profile": profile });
    let resp: serde_json::Value = match ureq::post(&url)
        .timeout(CLOUD_TIMEOUT)
        .set("authorization", &format!("Bearer {}", cloud.jwt))
        .set("content-type", "application/json")
        .send_json(body)
    {
        Ok(r) => match r.into_json() {
            Ok(v) => v,
            Err(e) => {
                eprintln!("savi ai: unparseable cloud response: {e}");
                return None;
            }
        },
        Err(e) => {
            eprintln!("savi ai: cloud /v2/ai/chat failed: {e}");
            return None;
        }
    };
    let text = resp["text"]
        .as_str()
        .map(str::to_string)
        .filter(|s| !s.trim().is_empty())?;
    // A missing `truncated` (older cloud build) reads as false — never invent
    // truncation, or a perfectly good reply gets thrown away.
    Some(CloudReply {
        text,
        truncated: resp["truncated"].as_bool().unwrap_or(false),
    })
}

pub(crate) use savi_study::prompt::{build_prompt, format_dialogue};

#[cfg(test)]
mod tests;
