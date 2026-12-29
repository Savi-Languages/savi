use super::*;

impl AppState {
    /// Whether ambient capture may record `lang` (already normalized to its
    /// base subtag).
    pub fn ambient_lang_allowed(&self, lang: &str) -> bool {
        self.ambient_langs.read().unwrap().iter().any(|l| l == lang)
    }

    /// Narrow (or widen) the ambient language set. Entries are trimmed and
    /// lowercased to their base subtag, so `["fr-CA"]` and `["FR"]` both mean
    /// French; empties are dropped.
    ///
    /// Returns the stored list. An input that normalizes to nothing is
    /// rejected by the caller rather than silently disabling ambient capture
    /// entirely — see `post_config_ambient_langs`.
    pub fn set_ambient_langs(&self, langs: &[String]) -> Vec<String> {
        let mut normalized: Vec<String> = Vec::new();
        for lang in langs {
            let base = normalize_lang(lang);
            if !base.is_empty() && !normalized.contains(&base) {
                normalized.push(base);
            }
        }
        *self.ambient_langs.write().unwrap() = normalized.clone();
        normalized
    }

    /// Mark the browser as actively watching. Called from the routes the
    /// extension hits while a show is playing.
    pub fn note_browser_activity(&self) {
        self.browser_busy_until_ms.store(
            savi_core::event::now_ms() + BROWSER_BUSY_GRACE_MS,
            std::sync::atomic::Ordering::Relaxed,
        );
    }

    /// Report whether Savi itself is making sound (the reviewer speaking a
    /// card, the re-listen player). `true` refreshes a short hold; `false`
    /// drops it immediately rather than waiting the hold out, so ambient
    /// resumes the moment the utterance ends.
    ///
    /// The webview has to tell us: Web Speech synthesis happens entirely
    /// inside the page and never touches the daemon or the network.
    /// Install the user-facing alert channel. Idempotent; first call wins.
    ///
    /// Rate-limits here rather than in the shell, so every producer gets the
    /// same protection and it can be tested without a UI: a full disk fails
    /// every write, so the unlimited rate is a dialog per audio chunk.
    pub fn set_fault_sink(&self, sink: FaultSink) {
        let last: Mutex<Option<std::time::Instant>> = Mutex::new(None);
        // Faults have TWO emitters — `report_fault` and the audio engine's own
        // `announce`, which holds a sink and never sees `AppState`. This
        // wrapper is the one place both converge, so the analytics event is
        // raised here: it then fires exactly when the user is told, and
        // inherits the same rate limit. A full disk fails every write, so an
        // unlimited version would be tens of events a second.
        let events = self.event_sink.clone();
        let limited: FaultSink = Arc::new(move |fault: CaptureFault| {
            {
                let mut last = last.lock().unwrap();
                if last.is_some_and(|t| t.elapsed() < FAULT_QUIET) {
                    return;
                }
                *last = Some(std::time::Instant::now());
            }
            if let Some(relay) = events.get() {
                // The CODE only. Title and detail name episodes and paths.
                relay(CaptureEvent {
                    code: "capture_fault".into(),
                    properties: serde_json::json!({ "reason": fault.code }),
                });
            }
            sink(fault);
        });
        self.audio_engine.set_fault_sink(limited.clone());
        let _ = self.fault_sink.set(limited);
    }

    /// Announce a capture fault. Always logged; shown to the user only when a
    /// shell has installed a sink.
    pub fn report_fault(&self, fault: CaptureFault) {
        eprintln!("savi: CAPTURE FAULT — {}: {}", fault.title, fault.detail);
        if let Some(sink) = self.fault_sink.get() {
            sink(fault);
        }
    }

    /// Install the diagnostics relay (see [`CaptureWarning`]). Idempotent;
    /// first call wins. No rate limiting: warnings fire per finished capture,
    /// not per audio chunk.
    pub fn set_warn_sink(&self, sink: WarnSink) {
        let _ = self.warn_sink.set(sink);
    }

    /// True the FIRST time `capture_id` is seen recording nothing it was asked
    /// to record. Reset by a fresh `capture/start`, so a later session for the
    /// same episode is heard again.
    pub(super) fn note_audio_off_once(&self, capture_id: &str) -> bool {
        self.audio_off_warned
            .lock()
            .unwrap()
            .insert(capture_id.to_string())
    }

    pub(super) fn clear_audio_off_warning(&self, capture_id: &str) {
        self.audio_off_warned.lock().unwrap().remove(capture_id);
    }

    /// Install the analytics relay (see [`CaptureEvent`]). Idempotent; first
    /// call wins.
    pub fn set_event_sink(&self, sink: EventSink) {
        let _ = self.event_sink.set(sink);
    }

    /// Report a capture-lifecycle fact. A no-op when no shell has installed a
    /// sink — headless runs and tests report nothing, which is correct: there
    /// is no session to attribute it to.
    pub fn report_event(&self, event: CaptureEvent) {
        if let Some(sink) = self.event_sink.get() {
            sink(event);
        }
    }

    /// Announce a capture warning. Always logged; relayed toward analytics
    /// only when a shell has installed a sink.
    pub fn report_warning(&self, warning: CaptureWarning) {
        eprintln!(
            "savi: CAPTURE WARNING [{}] — {}",
            warning.code, warning.message
        );
        if let Some(sink) = self.warn_sink.get() {
            sink(warning);
        }
    }

    pub fn note_self_audio(&self, playing: bool) {
        let until = if playing {
            savi_core::event::now_ms() + SELF_AUDIO_GRACE_MS
        } else {
            0
        };
        self.self_audio_busy_until_ms
            .store(until, std::sync::atomic::Ordering::Relaxed);
    }

    /// Whether ambient should ignore this process right now.
    ///
    /// Four exclusions, all closing double-counts the founder asked about:
    ///
    /// - **Everything, while Savi itself is making sound.** The belt to the
    ///   ownership rule's suspenders: attribution is per-platform and may not
    ///   exist at all (Windows), so when we know our own audio is playing,
    ///   nothing is recorded rather than trusting the tap to tell ours apart.
    ///
    /// - **Savi itself, always** — by ownership first, bundle id second. The
    ///   reviewer speaks the target word aloud; the tap would hear it and
    ///   record an encounter for the very word being reviewed, plus an
    ///   `ambient` session overlapping the `flashcard` one. The app must not
    ///   hear itself and call it exposure.
    /// - **Webview audio we cannot attribute.** Only when the platform won't
    ///   name an owner — see the inline comment.
    /// - **A browser, while the extension is reporting watched lines.** That
    ///   path already records the show from subtitles — exactly, with real
    ///   timings — so transcribing the same audio produces a worse duplicate
    ///   of both the words and the time. Capture *recording* was already safe
    ///   (the hub switches to Focused mode), but watching WITHOUT recording is
    ///   the common case, since `saviCaptureEnabled` defaults false.
    pub fn ambient_should_skip(
        &self,
        bundle_id: &str,
        owner: tap::ProcessOwner,
    ) -> bool {
        if !self.tap_hub.ambient_enabled() {
            return true;
        }
        // Our own sound is out loud right now: record nothing, from anyone.
        // The tap hears whatever is in the room, and on a platform that cannot
        // name the process behind a stream, "ours" is not a decidable
        // question — so this rule does not ask it.
        let self_audio_until = self
            .self_audio_busy_until_ms
            .load(std::sync::atomic::Ordering::Relaxed);
        if savi_core::event::now_ms() < self_audio_until {
            return true;
        }
        // Ours by ownership, whatever the process calls itself. Savi's webview
        // audio (the reviewer's TTS, the re-listen player) comes from a
        // `com.apple.WebKit.GPU` XPC helper, so no bundle id will ever
        // identify it — the responsible process is what does.
        if owner == tap::ProcessOwner::SelfApp {
            return true;
        }
        let lower = bundle_id.to_ascii_lowercase();
        if SELF_PROCESS_PREFIXES.iter().any(|p| lower.starts_with(p)) {
            return true;
        }
        // Unattributable webview audio: every WKWebView host shares one bundle
        // id (and every WebView2 host one executable name), so without an
        // owner we cannot tell our own reviewer from Safari or Edge. Losing
        // another browser's ambient minutes is recoverable; grading the
        // reviewer's own voice as exposure of the word under review is not.
        if owner == tap::ProcessOwner::Unknown
            && WEBVIEW_HELPER_PREFIXES.iter().any(|p| lower.starts_with(p))
        {
            return true;
        }
        if tap::matches_browser_bundle(bundle_id, tap::BROWSER_BUNDLE_PREFIXES)
        {
            let until = self
                .browser_busy_until_ms
                .load(std::sync::atomic::Ordering::Relaxed);
            return savi_core::event::now_ms() < until;
        }
        false
    }
}

/// How Savi's own processes identify themselves, lowercased, per platform
/// (see `tap`'s module docs on the two identity namespaces):
///
/// - macOS: the Tauri identifier from
///   `apps/desktop/src-tauri/tauri.conf.json`, as a PREFIX so helper
///   processes (`dev.leoncao.savi.helper`) are covered too;
/// - Windows: the shipped executable, which is named after the `savi` package
///   in `apps/desktop/src-tauri/Cargo.toml`.
const SELF_PROCESS_PREFIXES: &[&str] = &["dev.leoncao.savi", "savi.exe"];

/// The embedded-webview helpers, lowercased. Any webview's audio — including
/// Savi's own — is emitted under one of these, so a name alone can never
/// settle whose it is:
///
/// - macOS: the WebKit XPC helpers (`com.apple.WebKit.GPU` et al.);
/// - Windows: the WebView2 host every Edge-based embedder spawns.
const WEBVIEW_HELPER_PREFIXES: &[&str] =
    &["com.apple.webkit", "msedgewebview2.exe"];

impl AppState {
    /// Production state: opens the store. Language analyzers and the embedded
    /// JMdict/kanji indexes load lazily on first use (per language), so a user
    /// who never studies Japanese never loads its ~50 MB dictionary.
    pub fn new(config: ServerConfig) -> Result<Arc<Self>, ApiError> {
        let store = EventStore::open(&config.db_path)
            .map_err(|e| ApiError::internal(format!("open store: {e}")))?;
        // Recover any in-flight captures orphaned by a previous daemon exit:
        // the first `global()` call scans `<library>/.capture/*/manifest.json`
        // and rebuilds the in-memory sessions. Touching it here (rather than
        // lazily on the first capture request) makes startup the recovery
        // point, so a resumed episode is ready before the extension reconnects.
        capture::CaptureManager::global(&config.library_dir);
        // Same recovery point for account trust: restore the last provisioning
        // from disk so a restarted daemon — in particular an external one the
        // app never re-provisions — resumes verifying the owner's JWT instead
        // of dropping every caller into `accountUnverified` (savi#30).
        let trust = auth_jwt::TrustState::persisted_at(
            config.library_dir.join(".trust.json"),
        );
        let tap_hub = tap::hub::TapHub::system();
        let factory_hub = tap_hub.clone();
        Ok(Arc::new(Self {
            store: Mutex::new(store),
            outbox: Default::default(),
            analyzers: AnalyzerRegistry::new(),
            // Seeded permissively from config; the webview narrows it to the
            // studied language once it can (`POST /v2/config/ambient-langs`).
            ambient_langs: std::sync::RwLock::new(config.ambient_langs.clone()),
            config,
            trust,
            audio_engine: capture_audio::AudioEngine::new(),
            // Capture sessions focus the hub on the browser family; the
            // focus/unfocus lifecycle rides the engine's start/stop of this
            // source, so the tap is live inside the capture/start request.
            tap_factory: Box::new(move |hint| {
                Box::new(tap::hub::HubCaptureSource::new(
                    factory_hub.clone(),
                    tap::browser_prefixes(hint),
                ))
            }),
            tap_hub,
            browser_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
            self_audio_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
            fault_sink: Default::default(),
            warn_sink: Default::default(),
            audio_off_warned: Default::default(),
            event_sink: Default::default(),
        }))
    }

    pub(super) fn analyzer(
        &self,
        lang: &str,
    ) -> Result<Arc<dyn Analyzer>, ApiError> {
        self.analyzers.get(lang).ok_or_else(|| {
            if language_packs::required(lang).is_some() {
                return ApiError::bad_request(format!(
                    "Download the {lang} word forms pack in desktop Settings"
                ));
            }
            ApiError::bad_request(format!(
                "no analyzer registered for language '{lang}'"
            ))
        })
    }

    pub(super) fn read_library_root(&self, id: &str) -> PathBuf {
        library_sources::root_for(&self.config.library_dir, id)
    }
    pub(super) fn read_sidecar_path(&self, id: &str) -> PathBuf {
        self.read_library_root(id)
            .join(format!("{id}.sidecar.json"))
    }
    pub(super) fn read_audio_path(&self, id: &str) -> PathBuf {
        self.read_library_root(id).join(format!("{id}.m4a"))
    }

    pub(super) fn sidecar_path(&self, id: &str) -> PathBuf {
        self.config.library_dir.join(format!("{id}.sidecar.json"))
    }

    pub(super) fn audio_path(&self, id: &str) -> PathBuf {
        self.config.library_dir.join(format!("{id}.m4a"))
    }

    pub(super) fn recap_audio_path(&self, id: &str) -> PathBuf {
        self.config.library_dir.join(format!("{id}.recap.m4a"))
    }

    pub(super) fn load_sidecar(&self, id: &str) -> Result<Sidecar, ApiError> {
        if !valid_id(id) {
            return Err(ApiError::bad_request("invalid episode id"));
        }
        let raw = std::fs::read_to_string(self.read_sidecar_path(id)).map_err(
            |_| ApiError::not_found(format!("episode '{id}' not found")),
        )?;
        serde_json::from_str(&raw).map_err(|e| {
            ApiError::internal(format!("corrupt sidecar for '{id}': {e}"))
        })
    }

    pub(super) fn episode_lang(&self, sidecar: &Sidecar) -> String {
        let raw = sidecar
            .lang
            .clone()
            .unwrap_or_else(|| self.config.default_lang.clone());
        normalize_lang(&raw)
    }
}

/// Boot the ambient exposure pipeline when everything it needs exists: the
/// `whisper` feature, a readable model file, and a platform with taps. Any
/// missing piece disables it with one log line — capture recording is
/// unaffected either way. The always-on hub also means the system-audio TCC
/// prompt fires here, at daemon start, rather than at first capture.
///
/// A CONFIGURED-but-absent model is not a failure: the desktop shell fetches
/// it in the background on first run, so this waits rather than deciding
/// "off" forever at boot. The shell renames the finished file into place
/// atomically, so seeing the path at all means the download completed.
pub(super) fn start_ambient_if_configured(state: &Arc<AppState>) {
    // Platforms with a real `tap` adapter. Elsewhere the hub is inert (its
    // enumerator returns nothing), so starting the pipeline would spin a
    // thread forever over an empty stream.
    if !cfg!(any(target_os = "macos", target_os = "windows")) {
        return;
    }
    let Some(model) = state.config.whisper_model.clone() else {
        eprintln!("savi: ambient exposure off (no whisper model configured)");
        return;
    };

    if model.exists() {
        start_ambient_with_model(state, &model);
        return;
    }

    eprintln!(
        "savi: ambient exposure waiting for a model at {}",
        model.display()
    );
    let state = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(MODEL_POLL_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if model.exists() {
                start_ambient_with_model(&state, &model);
                return;
            }
        }
    });
}

/// Start the pipeline against a model that is present on disk.
fn start_ambient_with_model(state: &Arc<AppState>, model: &std::path::Path) {
    #[cfg(feature = "whisper")]
    {
        let transcriber = match transcribe::WhisperTranscriber::new(model) {
            Ok(t) => Arc::new(t) as Arc<dyn transcribe::Transcriber>,
            Err(e) => {
                eprintln!("savi: ambient exposure off ({e})");
                return;
            }
        };
        let events = state.tap_hub.start_ambient();
        // Leaked deliberately: the pipeline lives for the daemon's lifetime.
        std::mem::forget(ambient::start_ambient_engine(
            state.clone(),
            transcriber,
            events,
        ));
        eprintln!("savi: ambient exposure ON (model {})", model.display());
    }
    #[cfg(not(feature = "whisper"))]
    {
        let _ = (state, model);
        eprintln!(
            "savi: ambient exposure off (built without the whisper feature)"
        );
    }
}
