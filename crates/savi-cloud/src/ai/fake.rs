use super::{
    chat, translate, ChatMessage, ChatProvider, Completion, DeeplResult,
    Duration, LlmError, LlmTransport,
};

/// In-memory fake transport for tests: scripted per provider-name / DeepL-key,
/// recording call order so fallback + retry are assertable. Public (not
/// `#[cfg(test)]`) so integration tests in `tests/` can use it, like
/// `FakeGoogle`.
#[derive(Default)]
pub struct FakeLlm {
    chat: std::collections::HashMap<String, Result<String, u16>>,
    /// Providers whose scripted reply should report `truncated`.
    chat_truncated: std::collections::HashSet<String>,
    deepl: std::collections::HashMap<
        String,
        Result<(String, Option<String>), u16>,
    >,
    chat_log: std::sync::Mutex<Vec<String>>,
    chat_inputs: std::sync::Mutex<Vec<Vec<ChatMessage>>>,
    deepl_log: std::sync::Mutex<Vec<String>>,
    /// The `context` argument of each `translate` call, in order (proves the
    /// request's context reaches DeepL).
    deepl_contexts: std::sync::Mutex<Vec<Option<String>>>,
    /// `(provider, key, model)` of each chat call, in order. Names alone
    /// cannot tell the user's own Anthropic key from savi's (SV-10) — the
    /// credential actually spent is the thing worth asserting.
    chat_specs: std::sync::Mutex<Vec<(String, String, String)>>,
}

impl FakeLlm {
    pub fn new() -> Self {
        Self::default()
    }

    /// Script a provider's response: `Ok(text)` or `Err(http_status)`.
    pub fn with_chat(
        mut self,
        provider: &str,
        resp: Result<&str, u16>,
    ) -> Self {
        self.chat.insert(provider.into(), resp.map(str::to_string));
        self
    }

    /// Script a provider's reply as cut off at the token ceiling — the
    /// `finish_reason: "length"` / `stop_reason: "max_tokens"` case.
    pub fn with_truncated_chat(mut self, provider: &str, text: &str) -> Self {
        self.chat.insert(provider.into(), Ok(text.to_string()));
        self.chat_truncated.insert(provider.into());
        self
    }

    /// Script a DeepL key's response: `Ok((text, detected))` or `Err(status)`.
    pub fn with_deepl(
        mut self,
        key: &str,
        resp: Result<(&str, Option<&str>), u16>,
    ) -> Self {
        self.deepl.insert(
            key.into(),
            resp.map(|(t, d)| (t.to_string(), d.map(str::to_string))),
        );
        self
    }

    /// Provider names in the order `chat` was called (proves fallback + retry).
    pub fn chat_calls(&self) -> Vec<String> {
        self.chat_log.lock().unwrap().clone()
    }

    pub fn chat_inputs(&self) -> Vec<Vec<ChatMessage>> {
        self.chat_inputs.lock().unwrap().clone()
    }

    /// `(provider, key, model)` per chat call, in order — proves WHOSE key was
    /// spent and on which model, which `chat_calls` cannot.
    pub fn chat_specs(&self) -> Vec<(String, String, String)> {
        self.chat_specs.lock().unwrap().clone()
    }

    /// DeepL keys in the order `translate` was called.
    pub fn deepl_calls(&self) -> Vec<String> {
        self.deepl_log.lock().unwrap().clone()
    }

    /// The `context` passed to each `translate` call, in order.
    pub fn deepl_contexts(&self) -> Vec<Option<String>> {
        self.deepl_contexts.lock().unwrap().clone()
    }
}

impl LlmTransport for FakeLlm {
    fn chat(
        &self,
        p: &ChatProvider,
        messages: &[ChatMessage],
        _max_tokens: u32,
    ) -> Result<Completion, LlmError> {
        self.chat_log.lock().unwrap().push(p.name.clone());
        self.chat_inputs.lock().unwrap().push(messages.to_vec());
        self.chat_specs.lock().unwrap().push((
            p.name.clone(),
            p.key.clone(),
            p.model.clone(),
        ));
        match self.chat.get(&p.name) {
            Some(Ok(t)) => Ok(Completion {
                text: t.clone(),
                truncated: self.chat_truncated.contains(&p.name),
                usage: None,
            }),
            Some(Err(s)) => Err(LlmError::Status(*s, "fake".into())),
            None => Err(LlmError::Other(format!(
                "fake: unscripted provider {}",
                p.name
            ))),
        }
    }

    fn translate(
        &self,
        key: &str,
        _url: &str,
        _text: &str,
        _target: &str,
        _source: Option<&str>,
        context: Option<&str>,
        _timeout: Duration,
    ) -> Result<DeeplResult, LlmError> {
        self.deepl_log.lock().unwrap().push(key.to_string());
        self.deepl_contexts
            .lock()
            .unwrap()
            .push(context.map(str::to_string));
        match self.deepl.get(key) {
            Some(Ok((t, d))) => Ok(DeeplResult {
                text: t.clone(),
                detected_source_lang: d.clone(),
            }),
            Some(Err(s)) => Err(LlmError::Status(*s, "fake".into())),
            None => Err(LlmError::Other("fake: unscripted deepl key".into())),
        }
    }
}
