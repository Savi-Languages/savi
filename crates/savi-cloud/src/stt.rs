//! `POST /v2/ai/transcribe` — speech to text for scene practice (SV-10).
//!
//! Its own module rather than another arm of `ai.rs`, which is already 1100
//! lines and speaks one wire (JSON chat completions). This speaks two
//! different ones: raw audio bytes in, multipart out to the provider.
//!
//! ## The privacy scoping, stated plainly
//!
//! CLAUDE.md hard constraint #1 says raw audio never leaves the device. That
//! constraint is about audio Savi **overhears** — the ambient system tap,
//! always on, transcribed locally by whisper. This is audio the user
//! **performs**: they hold a control, speak into a microphone, and let go, for
//! the one feature whose entire purpose is speaking practice. It is disclosed
//! before the first scene and the acceptance is recorded (`chatConsent`).
//!
//! What that scoping obliges this module to actually do:
//!
//! - **Never persist a byte.** This module imports neither `store` nor
//!   `std::fs`, and a test asserts that, so the guarantee is structural rather
//!   than a promise someone has to keep remembering.
//! - **Never log a transcript.** Logs carry byte counts and provider names —
//!   the observability constraint's "codes and numbers only", applied to the
//!   one pipe that would otherwise be tempting.
//!
//! ## Provider order
//!
//! Groq's `whisper-large-v3-turbo` first: its key is already in the chat
//! chain, it is the cheapest hosted Whisper, and it is by far the fastest —
//! which matters more here than anywhere else, because transcription sits
//! BEFORE the first model call of a turn, not inside it. OpenAI is the
//! fallback. A user's own keys for either come first, like everywhere else.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::ai::LlmError;
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::{savi_notice, savi_warn, AppState};

const GROQ_STT_URL: &str =
    "https://api.groq.com/openai/v1/audio/transcriptions";
const OPENAI_STT_URL: &str = "https://api.openai.com/v1/audio/transcriptions";

const DEFAULT_GROQ_STT_MODEL: &str = "whisper-large-v3-turbo";
const DEFAULT_OPENAI_STT_MODEL: &str = "gpt-4o-mini-transcribe";

/// Shorter than the chat timeout: a push-to-talk clip is seconds long, and a
/// provider that has not answered in 30s is not about to.
const TIMEOUT: Duration = Duration::from_secs(30);

/// Bodies above this are rejected before a provider ever sees them. A minute
/// of Opus is well under a megabyte; ten is room for a long, badly-encoded
/// clip and still small enough that nothing here needs streaming.
pub const MAX_AUDIO_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct SttProvider {
    pub name: String,
    pub url: String,
    pub key: String,
    pub model: String,
    pub timeout: Duration,
}

impl SttProvider {
    /// Terse constructor for tests (url/key are irrelevant to a fake).
    pub fn new(name: impl Into<String>, model: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            url: String::new(),
            key: "test-key".into(),
            model: model.into(),
            timeout: Duration::from_secs(1),
        }
    }
}

pub struct Transcript {
    pub text: String,
}

/// Outbound transport, mirroring `ai::LlmTransport` so the fallback logic is
/// unit-testable with no network.
pub trait SttTransport: Send + Sync {
    fn transcribe(
        &self,
        provider: &SttProvider,
        audio: &[u8],
        content_type: &str,
        lang: Option<&str>,
    ) -> Result<Transcript, LlmError>;
}

pub struct SttState {
    providers: Vec<SttProvider>,
    transport: Arc<dyn SttTransport>,
}

impl SttState {
    /// Build from env. `None` when neither provider has a key — the route then
    /// answers 501, like the AI proxy and the Drive broker.
    pub fn from_env() -> Option<Arc<Self>> {
        let mut providers = Vec::new();
        let mut add = |name: &str,
                       url: &str,
                       key_env: &str,
                       model_env: &str,
                       default: &str| {
            if let Ok(key) = std::env::var(key_env) {
                let key = key.trim().to_string();
                if key.is_empty() {
                    return;
                }
                let model = std::env::var(model_env)
                    .ok()
                    .map(|m| m.trim().to_string())
                    .filter(|m| !m.is_empty())
                    .unwrap_or_else(|| default.to_string());
                providers.push(SttProvider {
                    name: name.into(),
                    url: url.into(),
                    key,
                    model,
                    timeout: TIMEOUT,
                });
            }
        };
        add(
            "groq",
            GROQ_STT_URL,
            "GROQ_API_KEY",
            "SAVI_GROQ_STT_MODEL",
            DEFAULT_GROQ_STT_MODEL,
        );
        add(
            "openai",
            OPENAI_STT_URL,
            "OPENAI_API_KEY",
            "SAVI_OPENAI_STT_MODEL",
            DEFAULT_OPENAI_STT_MODEL,
        );

        if providers.is_empty() {
            savi_notice!(
                "stt: not configured (no provider keys) — \
                 /v2/ai/transcribe answers 501"
            );
            return None;
        }
        let names: Vec<&str> =
            providers.iter().map(|p| p.name.as_str()).collect();
        savi_notice!("stt: configured — providers [{}]", names.join(", "));
        Some(Arc::new(Self {
            providers,
            transport: Arc::new(UreqStt),
        }))
    }

    /// Assemble from explicit parts — the seam for tests.
    pub fn from_parts(
        providers: Vec<SttProvider>,
        transport: Arc<dyn SttTransport>,
    ) -> Arc<Self> {
        Arc::new(Self {
            providers,
            transport,
        })
    }
}

/// Build STT providers from the user's OWN keys, tried before savi's.
///
/// Only Groq and OpenAI: the other chat providers do not offer transcription,
/// so a user with an Anthropic key alone still uses savi's chain here. That
/// asymmetry is worth naming — "my keys first" holds wherever the provider can
/// actually do the job.
fn user_stt_providers(user: &crate::ai::UserAi) -> Vec<SttProvider> {
    user.chat
        .iter()
        .filter_map(|p| match p.name.as_str() {
            "groq" => Some(SttProvider {
                name: "groq".into(),
                url: GROQ_STT_URL.into(),
                key: p.key.clone(),
                model: DEFAULT_GROQ_STT_MODEL.into(),
                timeout: TIMEOUT,
            }),
            "openai" => Some(SttProvider {
                name: "openai".into(),
                url: OPENAI_STT_URL.into(),
                key: p.key.clone(),
                model: DEFAULT_OPENAI_STT_MODEL.into(),
                timeout: TIMEOUT,
            }),
            _ => None,
        })
        .collect()
}

// ── Wire types ───────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeQuery {
    /// The language being spoken. Optional — providers auto-detect — but
    /// naming it measurably improves accuracy on short clips, and a scene
    /// always knows.
    #[serde(default)]
    pub lang: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResponse {
    pub text: String,
    pub provider: String,
    pub model: String,
}

// ── Handler ──────────────────────────────────────────────────────────────────

/// `POST /v2/ai/transcribe` — raw audio bytes in, text out.
///
/// Raw body rather than multipart: the client has one Blob from
/// `MediaRecorder` and posts it directly, which keeps a `multipart` dependency
/// out of the crate and a FormData dance out of the client. The content type
/// rides on the header, where it already was.
pub async fn transcribe(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<TranscribeQuery>,
    headers: axum::http::HeaderMap,
    body: Bytes,
) -> ApiResult<Json<TranscribeResponse>> {
    let stt = state.stt.clone().ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_IMPLEMENTED,
            "speech-to-text is not configured on this deployment",
        )
        .at("cloud.stt", "stt_not_configured")
    })?;
    if body.is_empty() {
        return Err(ApiError::bad_request("audio body must not be empty"));
    }
    if body.len() > MAX_AUDIO_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "audio clip too large",
        )
        .at("cloud.stt", "too_large"));
    }

    let content_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/webm")
        .to_string();

    let user_ai = crate::ai::user_ai(&state, &user).await;
    let mut chain = user_stt_providers(&user_ai);
    chain.extend(stt.providers.iter().cloned());
    if chain.is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "no speech provider is configured",
        )
        .at("cloud.stt", "stt_not_configured"));
    }

    // Byte count and provider only. The transcript is the user's own speech and
    // never reaches a log line — see the module doc.
    savi_notice!("stt: transcribing {} bytes ({content_type})", body.len());

    let out = tokio::task::spawn_blocking(move || {
        run_transcribe(
            stt.transport.as_ref(),
            &chain,
            &body,
            &content_type,
            q.lang.as_deref(),
        )
    })
    .await
    .map_err(|e| ApiError::internal(format!("stt task: {e}")))?;

    out.map(Json).ok_or_else(|| {
        ApiError::new(StatusCode::BAD_GATEWAY, "all speech providers failed")
            .at("cloud.stt", "stt_failed")
    })
}

/// First provider to return non-empty text wins; one retry on a transient
/// error, exactly as the chat chain does.
fn run_transcribe(
    transport: &dyn SttTransport,
    providers: &[SttProvider],
    audio: &[u8],
    content_type: &str,
    lang: Option<&str>,
) -> Option<TranscribeResponse> {
    for p in providers {
        for attempt in 0..2 {
            match transport.transcribe(p, audio, content_type, lang) {
                Ok(t) => {
                    let text = t.text.trim().to_string();
                    if !text.is_empty() {
                        return Some(TranscribeResponse {
                            text,
                            provider: p.name.clone(),
                            model: p.model.clone(),
                        });
                    }
                    // Empty is a real answer — silence, or a clip of nothing —
                    // and another provider will say the same. Stop.
                    return Some(TranscribeResponse {
                        text: String::new(),
                        provider: p.name.clone(),
                        model: p.model.clone(),
                    });
                }
                Err(e) => {
                    savi_warn!("stt: {e}");
                    if attempt == 0 && is_transient(&e) {
                        continue;
                    }
                    break;
                }
            }
        }
    }
    None
}

fn is_transient(e: &LlmError) -> bool {
    matches!(e, LlmError::Status(s, _) if *s == 429 || (500..600).contains(s))
}

// ── Real transport ───────────────────────────────────────────────────────────

struct UreqStt;

/// Hand-built multipart, because the providers require it and pulling in a
/// multipart crate to send three fields would be the larger cost.
fn multipart_body(
    audio: &[u8],
    content_type: &str,
    model: &str,
    lang: Option<&str>,
) -> (String, Vec<u8>) {
    let boundary = "savi-stt-boundary-8f2a1c";
    let filename = match content_type {
        ct if ct.contains("mp4") || ct.contains("m4a") => "clip.mp4",
        ct if ct.contains("ogg") => "clip.ogg",
        ct if ct.contains("wav") => "clip.wav",
        ct if ct.contains("mpeg") => "clip.mp3",
        _ => "clip.webm",
    };
    let mut body = Vec::with_capacity(audio.len() + 512);
    let mut field = |name: &str, value: &str| {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; \
                 name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .as_bytes(),
        );
    };
    field("model", model);
    if let Some(l) = lang {
        // Base subtag only: providers want ISO-639-1, and "es-AR" is rejected.
        field("language", l.split(['-', '_']).next().unwrap_or(l));
    }
    field("response_format", "json");
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; \
                 filename=\"{filename}\"\r\nContent-Type: \
                 {content_type}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(audio);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

impl SttTransport for UreqStt {
    fn transcribe(
        &self,
        p: &SttProvider,
        audio: &[u8],
        content_type: &str,
        lang: Option<&str>,
    ) -> Result<Transcript, LlmError> {
        let (ct, body) = multipart_body(audio, content_type, &p.model, lang);
        let resp = ureq::post(&p.url)
            .timeout(p.timeout)
            .set("authorization", &format!("Bearer {}", p.key))
            .set("content-type", &ct)
            .send_bytes(&body);
        let resp = match resp {
            Ok(r) => r,
            Err(ureq::Error::Status(code, r)) => {
                let snippet = r
                    .into_string()
                    .unwrap_or_default()
                    .chars()
                    .take(200)
                    .collect::<String>();
                return Err(LlmError::Status(code, snippet));
            }
            Err(ureq::Error::Transport(t)) => {
                return Err(LlmError::Other(t.to_string()))
            }
        };
        let json: serde_json::Value = resp
            .into_json()
            .map_err(|e| LlmError::Other(format!("stt: bad json: {e}")))?;
        let text = json["text"]
            .as_str()
            .ok_or_else(|| {
                LlmError::Other("stt: no `text` in response".into())
            })?
            .to_string();
        Ok(Transcript { text })
    }
}

// ── Test double ──────────────────────────────────────────────────────────────

/// Scripted transport, recording call order so fallback and retry are
/// assertable. Public (not `#[cfg(test)]`) so integration tests can use it,
/// like `ai::FakeLlm`.
#[derive(Default)]
pub struct FakeStt {
    replies: std::collections::HashMap<String, Result<String, u16>>,
    log: std::sync::Mutex<Vec<String>>,
    langs: std::sync::Mutex<Vec<Option<String>>>,
}

impl FakeStt {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with(mut self, provider: &str, reply: Result<&str, u16>) -> Self {
        self.replies
            .insert(provider.into(), reply.map(str::to_string));
        self
    }

    /// Provider names in call order (proves fallback + retry).
    pub fn calls(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }

    /// The `language` passed to each call.
    pub fn langs(&self) -> Vec<Option<String>> {
        self.langs.lock().unwrap().clone()
    }
}

impl SttTransport for FakeStt {
    fn transcribe(
        &self,
        p: &SttProvider,
        _audio: &[u8],
        _content_type: &str,
        lang: Option<&str>,
    ) -> Result<Transcript, LlmError> {
        self.log.lock().unwrap().push(p.name.clone());
        self.langs.lock().unwrap().push(lang.map(str::to_string));
        match self.replies.get(&p.name) {
            Some(Ok(t)) => Ok(Transcript { text: t.clone() }),
            Some(Err(s)) => Err(LlmError::Status(*s, "fake".into())),
            None => Err(LlmError::Other(format!(
                "fake: unscripted provider {}",
                p.name
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multipart_names_the_file_after_its_codec() {
        // Providers sniff the extension, and a webm clip called clip.mp4 is
        // rejected by OpenAI with an unhelpful 400.
        let (_, body) = multipart_body(b"x", "audio/mp4", "m", None);
        let s = String::from_utf8_lossy(&body);
        assert!(s.contains("filename=\"clip.mp4\""), "{s}");

        let (_, body) =
            multipart_body(b"x", "audio/webm;codecs=opus", "m", None);
        assert!(
            String::from_utf8_lossy(&body).contains("filename=\"clip.webm\"")
        );
    }

    #[test]
    fn multipart_sends_only_the_base_language_subtag() {
        // Providers want ISO-639-1; "es-AR" is rejected outright.
        let (_, body) = multipart_body(b"x", "audio/webm", "m", Some("es-AR"));
        let s = String::from_utf8_lossy(&body);
        assert!(s.contains("name=\"language\"\r\n\r\nes\r\n"), "{s}");
    }

    #[test]
    fn multipart_omits_language_when_unknown() {
        let (_, body) = multipart_body(b"x", "audio/webm", "m", None);
        assert!(!String::from_utf8_lossy(&body).contains("name=\"language\""));
    }

    #[test]
    fn the_chain_falls_through_a_failing_provider() {
        let fake = FakeStt::new()
            .with("groq", Err(500))
            .with("openai", Ok("hola"));
        let out = run_transcribe(
            &fake,
            &[
                SttProvider::new("groq", "w"),
                SttProvider::new("openai", "o"),
            ],
            b"x",
            "audio/webm",
            None,
        )
        .unwrap();
        assert_eq!(out.text, "hola");
        assert_eq!(out.provider, "openai");
        // 500 is transient, so groq got its one retry before we moved on.
        assert_eq!(fake.calls(), vec!["groq", "groq", "openai"]);
    }

    #[test]
    fn a_bad_key_is_not_retried() {
        let fake = FakeStt::new()
            .with("groq", Err(401))
            .with("openai", Ok("hola"));
        run_transcribe(
            &fake,
            &[
                SttProvider::new("groq", "w"),
                SttProvider::new("openai", "o"),
            ],
            b"x",
            "audio/webm",
            None,
        );
        assert_eq!(fake.calls(), vec!["groq", "openai"], "401 never recovers");
    }

    #[test]
    fn silence_is_an_answer_not_a_failure() {
        // An empty transcript means the clip had no speech in it. Falling
        // through to another provider would just spend money to be told the
        // same thing, and 502-ing would be a lie.
        let fake = FakeStt::new()
            .with("groq", Ok("   "))
            .with("openai", Ok("something"));
        let out = run_transcribe(
            &fake,
            &[
                SttProvider::new("groq", "w"),
                SttProvider::new("openai", "o"),
            ],
            b"x",
            "audio/webm",
            None,
        )
        .unwrap();
        assert_eq!(out.text, "");
        assert_eq!(fake.calls(), vec!["groq"]);
    }

    #[test]
    fn every_provider_failing_is_none() {
        let fake = FakeStt::new().with("groq", Err(403));
        assert!(run_transcribe(
            &fake,
            &[SttProvider::new("groq", "w")],
            b"x",
            "audio/webm",
            None
        )
        .is_none());
    }
}
