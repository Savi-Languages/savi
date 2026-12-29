use super::{
    savi_notice, savi_warn, AiState, AppState, Arc, ChatProvider, HashMap,
    Instant, LlmTransport, Mutex, Profile, UreqLlm, UserAi, ANTHROPIC_URL,
    CEREBRAS_URL, DEFAULT_ANTHROPIC_MODEL, DEFAULT_CEREBRAS_MODEL,
    DEFAULT_GEMINI_MODEL, DEFAULT_GROQ_MODEL, DEFAULT_OPENAI_MODEL,
    DEFAULT_OPENROUTER_MODELS, GEMINI_URL, GROQ_URL, OPENAI_URL,
    OPENROUTER_TIMEOUT, OPENROUTER_URL, TIMEOUT, USER_CHAIN_TTL,
};

impl AiState {
    /// Build from env. `None` when nothing is configured (no chat provider AND
    /// no DeepL key) — the routes then answer 501, like the Drive broker.
    pub fn from_env() -> Option<Arc<Self>> {
        let chat_providers = chat_providers_from_env();
        let deepl_keys = deepl_keys_from_env();
        if chat_providers.is_empty() && deepl_keys.is_empty() {
            savi_notice!(
                "ai: not configured (no provider keys) — /v2/ai routes \
                 answer 501"
            );
            return None;
        }
        let mut names: Vec<&str> =
            chat_providers.iter().map(|p| p.name.as_str()).collect();
        names.dedup();
        savi_notice!(
            "ai: configured — chat providers [{}], {} deepl key(s)",
            names.join(", "),
            deepl_keys.len()
        );
        Some(Arc::new(Self {
            chat_providers,
            deepl_keys,
            transport: Arc::new(UreqLlm),
            user_chains: Mutex::new(HashMap::new()),
        }))
    }

    /// Assemble from explicit parts — the seam for tests (inject a `FakeLlm`).
    pub fn from_parts(
        chat_providers: Vec<ChatProvider>,
        deepl_keys: Vec<String>,
        transport: Arc<dyn LlmTransport>,
    ) -> Arc<Self> {
        Arc::new(Self {
            chat_providers,
            deepl_keys,
            transport,
            user_chains: Mutex::new(HashMap::new()),
        })
    }

    /// The provider list ordered for a profile (fast → Groq/Cerebras first).
    pub(super) fn ordered(&self, profile: Profile) -> Vec<ChatProvider> {
        Self::for_profile(self.chat_providers.clone(), profile)
    }

    /// The effective chain: the user's own providers first, then savi's.
    ///
    /// The profile sort applies WITHIN each tier, never across it — a `fast`
    /// request still spends the user's Anthropic key before savi's Groq one,
    /// because "my keys first" is the promise and latency is the preference.
    pub(super) fn ordered_with(
        &self,
        user: &UserAi,
        profile: Profile,
    ) -> Vec<ChatProvider> {
        let mut v = Self::for_profile(user.chat.clone(), profile);
        v.extend(self.ordered(profile));
        v
    }

    pub(super) fn for_profile(
        mut v: Vec<ChatProvider>,
        profile: Profile,
    ) -> Vec<ChatProvider> {
        if profile == Profile::Fast {
            // Stable sort keeps each group's configured priority.
            v.sort_by_key(|p| {
                if p.name == "groq" || p.name == "cerebras" {
                    0
                } else {
                    1
                }
            });
        }
        v
    }

    /// Drop this user's cached chain — called when they add or delete a key,
    /// so an edit takes effect on the next request instead of within a minute.
    pub fn invalidate_user(&self, user: &str) {
        if let Ok(mut m) = self.user_chains.lock() {
            m.remove(user);
        }
    }

    fn cached_user_chain(&self, user: &str) -> Option<UserAi> {
        let m = self.user_chains.lock().ok()?;
        let (at, chain) = m.get(user)?;
        (at.elapsed() < USER_CHAIN_TTL).then(|| chain.clone())
    }

    fn store_user_chain(&self, user: &str, chain: &UserAi) {
        if let Ok(mut m) = self.user_chains.lock() {
            m.insert(user.to_string(), (Instant::now(), chain.clone()));
        }
    }
}

/// Build a chain entry from one of the user's stored keys.
///
/// `None` for a provider that is not a CHAT provider (DeepL), which the caller
/// routes to [`UserAi::deepl`] instead.
fn user_chat_provider(
    name: &str,
    key: String,
    model: Option<String>,
) -> Option<ChatProvider> {
    let (anthropic, url, default_model, timeout) = match name {
        "openrouter" => (
            false,
            OPENROUTER_URL,
            DEFAULT_OPENROUTER_MODELS[0],
            OPENROUTER_TIMEOUT,
        ),
        "gemini" => (false, GEMINI_URL, DEFAULT_GEMINI_MODEL, TIMEOUT),
        "groq" => (false, GROQ_URL, DEFAULT_GROQ_MODEL, TIMEOUT),
        "cerebras" => (false, CEREBRAS_URL, DEFAULT_CEREBRAS_MODEL, TIMEOUT),
        "openai" => (false, OPENAI_URL, DEFAULT_OPENAI_MODEL, TIMEOUT),
        "anthropic" => (true, ANTHROPIC_URL, DEFAULT_ANTHROPIC_MODEL, TIMEOUT),
        _ => return None,
    };
    Some(ChatProvider {
        name: name.into(),
        anthropic,
        url: url.into(),
        key,
        model: model
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| default_model.to_string()),
        timeout,
        // Same measurement as the env chain: Groq's models reason, and an
        // unbounded thinking budget is what starves the answer.
        low_reasoning: name == "groq",
        own: true,
    })
}

/// The model this user picked per provider, from the roaming settings.
///
/// `ai.model.<provider>`, alongside every other roaming preference, rather
/// than a column on the key. The model is a CHOICE and the key is a
/// CREDENTIAL, and storing them together meant changing your mind about a
/// model required pasting the credential again — the row has no update path
/// and deliberately never reads a key back.
///
/// Never an error: an unreadable settings row means "no preference", and the
/// caller falls back to what the key row carries and then to savi's default.
/// `ai.model.<provider>` and `ai.learningModel.<provider>`, as two maps.
async fn chosen_models(
    state: &AppState,
    user: &str,
) -> (HashMap<String, String>, HashMap<String, String>) {
    let read =
        |field: &str, value: &serde_json::Value| -> HashMap<String, String> {
            let mut out = HashMap::new();
            if let Some(models) = value.get(field).and_then(|v| v.as_object()) {
                for (provider, value) in models {
                    if let Some(model) =
                        value.as_str().map(str::trim).filter(|m| !m.is_empty())
                    {
                        out.insert(provider.clone(), model.to_string());
                    }
                }
            }
            out
        };
    let Ok(settings) = state.store.settings(user).await else {
        return Default::default();
    };
    let Some(row) = settings.get("ai") else {
        return Default::default();
    };
    (read("model", &row.value), read("learningModel", &row.value))
}

/// This user's own providers, from `api_keys`, cached for [`USER_CHAIN_TTL`].
///
/// Never an error: a deployment with no sealing secret, a row that fails to
/// open, or a store hiccup all mean "this user has no keys of their own", and
/// the caller falls back to savi's chain. Refusing the whole request because a
/// stale row won't decrypt would be a worse trade than quietly spending savi's
/// key — and the failure is logged either way.
pub async fn user_ai(state: &AppState, user: &str) -> UserAi {
    let Some(ai) = state.ai.as_ref() else {
        return UserAi::default();
    };
    if let Some(hit) = ai.cached_user_chain(user) {
        return hit;
    }
    let mut out = UserAi::default();
    let (chosen, learning) = chosen_models(state, user).await;
    out.learning_models = learning;
    if let Some(seal) = state.seal_key.as_ref() {
        match state.store.api_keys(user, None).await {
            Ok(rows) => {
                // NEWEST FIRST. The store hands these back oldest-first —
                // right for the OpenSubtitles quota loop, wrong here. Adding a
                // key is how you say "use this one": nobody pastes a second
                // Anthropic key hoping the first still wins, and with no
                // reorder control in settings the alternative is delete-and-
                // re-add every other key to promote one. `rev()` rather than a
                // re-sort so it stays exactly the store's order, inverted.
                for row in rows.iter().rev().filter(|r| r.sealed) {
                    let key = match crate::keys::open_value(seal, user, row) {
                        Ok(k) => k,
                        Err(e) => {
                            // Named by provider + id only — never the value.
                            savi_warn!(
                                "ai: user key {} ({}) will not open: {e}",
                                row.id,
                                row.provider
                            );
                            continue;
                        }
                    };
                    if row.provider == "deepl" {
                        out.deepl.push(key);
                    } else if let Some(p) = user_chat_provider(
                        &row.provider,
                        key,
                        chosen
                            .get(&row.provider)
                            .cloned()
                            .or_else(|| row.model.clone()),
                    ) {
                        out.chat.push(p);
                    }
                }
            }
            Err(e) => savi_warn!("ai: could not read user keys: {e}"),
        }
    }
    ai.store_user_chain(user, &out);
    out
}

fn env_val(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// The chat providers configured by env, in fallback order. Each is included
/// only when its key is present. Mirrors the daemon's old `providers()`.
fn chat_providers_from_env() -> Vec<ChatProvider> {
    let mut out = Vec::new();

    // OpenRouter contributes one chain entry per configured model, all sharing
    // its key, tried before falling through to the next provider.
    if let Some(key) = env_val("OPENROUTER_API_KEY") {
        for model in openrouter_models() {
            out.push(ChatProvider {
                name: "openrouter".into(),
                anthropic: false,
                url: OPENROUTER_URL.into(),
                key: key.clone(),
                model,
                timeout: OPENROUTER_TIMEOUT,
                low_reasoning: false,
                own: false,
            });
        }
    }

    let mut add = |name: &str,
                   anthropic: bool,
                   url: &str,
                   key_env: &str,
                   model_env: &str,
                   default_model: &str| {
        if let Some(key) = env_val(key_env) {
            let model =
                env_val(model_env).unwrap_or_else(|| default_model.to_string());
            out.push(ChatProvider {
                name: name.into(),
                anthropic,
                url: url.into(),
                key,
                model,
                timeout: TIMEOUT,
                // Measured on Groq's gpt-oss-120b: default reasoning ran
                // 372–1318 characters for the SAME prompt, and the long tail
                // ate the whole budget before any answer appeared. At `low`
                // it is ~110 characters and ~50 completion tokens, every time.
                low_reasoning: name == "groq",
                own: false,
            });
        }
    };
    add(
        "gemini",
        false,
        GEMINI_URL,
        "GEMINI_API_KEY",
        "SAVI_GEMINI_MODEL",
        DEFAULT_GEMINI_MODEL,
    );
    add(
        "groq",
        false,
        GROQ_URL,
        "GROQ_API_KEY",
        "SAVI_GROQ_MODEL",
        DEFAULT_GROQ_MODEL,
    );
    add(
        "cerebras",
        false,
        CEREBRAS_URL,
        "CEREBRAS_API_KEY",
        "SAVI_CEREBRAS_MODEL",
        DEFAULT_CEREBRAS_MODEL,
    );
    add(
        "openai",
        false,
        OPENAI_URL,
        "OPENAI_API_KEY",
        "SAVI_OPENAI_MODEL",
        DEFAULT_OPENAI_MODEL,
    );
    add(
        "anthropic",
        true,
        ANTHROPIC_URL,
        "SAVI_ANTHROPIC_API_KEY",
        "SAVI_ANTHROPIC_MODEL",
        DEFAULT_ANTHROPIC_MODEL,
    );
    out
}

/// The OpenRouter model list (override via `SAVI_OPENROUTER_MODEL`,
/// comma/newline).
fn openrouter_models() -> Vec<String> {
    match env_val("SAVI_OPENROUTER_MODEL") {
        Some(s) => {
            let list: Vec<String> = s
                .split(['\n', ','])
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty())
                .collect();
            if list.is_empty() {
                default_openrouter_models()
            } else {
                list
            }
        }
        None => default_openrouter_models(),
    }
}

fn default_openrouter_models() -> Vec<String> {
    DEFAULT_OPENROUTER_MODELS
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// DeepL keys from `DEEPL_API_KEYS` (comma/newline) plus a single
/// `DEEPL_API_KEY`.
fn deepl_keys_from_env() -> Vec<String> {
    let mut keys: Vec<String> = Vec::new();
    if let Some(list) = env_val("DEEPL_API_KEYS") {
        keys.extend(
            list.split([',', '\n'])
                .map(|k| k.trim().to_string())
                .filter(|k| !k.is_empty()),
        );
    }
    if let Some(single) = env_val("DEEPL_API_KEY") {
        if !keys.contains(&single) {
            keys.push(single);
        }
    }
    keys
}

// ── Fallback core (transport-agnostic — the tested logic) ────────────────────
