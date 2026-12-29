use super::*;

// ── Ambient exclusions ────────────────────────────────────────────────

#[test]
fn ambient_never_records_savi_itself() {
    // The reviewer speaks the target word aloud. Without this the tap
    // hears it and files an encounter for the very word being reviewed —
    // the app grading itself as passive exposure — plus an `ambient`
    // session overlapping the `flashcard` one.
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());
    assert!(state.ambient_should_skip("dev.leoncao.savi", ProcessOwner::Other));
    assert!(state
        .ambient_should_skip("dev.leoncao.savi.helper", ProcessOwner::Other));
    // Case-insensitively, since bundle ids arrive as the OS reports them.
    assert!(state.ambient_should_skip("DEV.LEONCAO.SAVI", ProcessOwner::Other));
}

#[test]
fn ambient_never_records_our_own_webview_whatever_its_bundle_id_says() {
    // Savi's own webview (the reviewer's TTS, the re-listen player) emits
    // audio from a shared `com.apple.WebKit.GPU` XPC helper, NOT from
    // `dev.leoncao.savi` — so the own-bundle rule above never sees it, and
    // the tap recorded the reviewer's own voice as passive exposure of the
    // very words under review (observed 2026-08-02: 131 s of
    // `ambient:com.apple.WebKit.GPU` overlapping one review session).
    // Ownership, not the bundle id, is what settles this.
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());
    assert!(state
        .ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::SelfApp));
    // Helpers of ours that report no bundle id at all are still ours.
    assert!(state.ambient_should_skip("", ProcessOwner::SelfApp));
}

#[test]
fn ambient_records_another_apps_webview_audio() {
    // The whole point of attributing by owner: Safari (or any other
    // WKWebView host) playing target-language audio is real exposure. Its
    // helper shares the `com.apple.WebKit.GPU` bundle id with ours —
    // three different apps hold one on a normal desktop — so a blanket
    // WebKit skip threw away everyone else's audio to exclude our own.
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());
    assert!(
        !state.ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::Other)
    );
    let safari = "com.apple.Safari";
    assert!(!state.ambient_should_skip(safari, ProcessOwner::Other));
}

#[test]
fn unattributable_webview_audio_is_skipped() {
    // If the responsibility lookup is unavailable (a macOS that drops the
    // symbol), our own webview is indistinguishable from Safari's. Losing
    // Safari's ambient minutes is recoverable; grading the reviewer's own
    // voice as exposure of the word under review corrupts the data.
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());
    assert!(state
        .ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::Unknown));
    // Targeted, not global: an unattributable Spotify is still Spotify.
    assert!(
        !state.ambient_should_skip("com.spotify.client", ProcessOwner::Unknown)
    );
}

/// The Windows halves of the three rules above. Same states, same
/// verdicts, different spellings — the identity namespaces are parallel by
/// construction (see `tap`'s module docs), and this is what keeps the two
/// from drifting apart.
#[test]
fn the_windows_identities_are_judged_exactly_like_the_macos_ones() {
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());

    // Ours by name: the shipped executable, case-insensitively.
    assert!(state.ambient_should_skip("savi.exe", ProcessOwner::Other));
    assert!(state.ambient_should_skip("Savi.exe", ProcessOwner::Other));

    // Ours by ownership: our WebView2 host is a child of savi.exe, so the
    // reviewer's TTS and the re-listen player land here — the same trap
    // `com.apple.WebKit.GPU` is on macOS.
    assert!(
        state.ambient_should_skip("msedgewebview2.exe", ProcessOwner::SelfApp)
    );

    // Someone ELSE's WebView2 host is real exposure, exactly as another
    // app's WKWebView is.
    assert!(
        !state.ambient_should_skip("msedgewebview2.exe", ProcessOwner::Other)
    );

    // Unattributable webview audio is skipped rather than guessed at.
    assert!(
        state.ambient_should_skip("msedgewebview2.exe", ProcessOwner::Unknown)
    );
    assert!(!state.ambient_should_skip("spotify.exe", ProcessOwner::Unknown));

    // Edge the BROWSER is not a webview host: it yields to the extension
    // while watching, and is recorded otherwise.
    assert!(!state.ambient_should_skip("msedge.exe", ProcessOwner::Other));
    state.note_browser_activity();
    assert!(state.ambient_should_skip("msedge.exe", ProcessOwner::Other));
    assert!(state.ambient_should_skip("chrome.exe", ProcessOwner::Other));
    assert!(!state.ambient_should_skip("spotify.exe", ProcessOwner::Other));
}

#[test]
fn nothing_at_all_is_recorded_while_savi_itself_is_playing_audio() {
    // Belt and suspenders over the ownership rule, which is only as good
    // as the platform's attribution — macOS answers by responsible
    // process, Windows will have to answer some other way, and neither is
    // guaranteed. While our own audio is out loud, no process is recorded
    // at all, however it identifies itself and whoever owns it. The cost
    // is real (a Spanish podcast playing behind a review is not counted)
    // and deliberate: those minutes are already credited as `flashcard`.
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());
    state.note_self_audio(true);
    assert!(
        state.ambient_should_skip("com.spotify.client", ProcessOwner::Other)
    );
    assert!(
        state.ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::Other)
    );
    assert!(state
        .ambient_should_skip("com.rosettastone.Learn", ProcessOwner::Other));

    // Released the moment playback stops — not at the end of the hold.
    state.note_self_audio(false);
    assert!(
        !state.ambient_should_skip("com.spotify.client", ProcessOwner::Other)
    );
}

#[test]
fn the_self_audio_hold_expires_when_the_keepalive_stops() {
    // A webview that crashed or was killed mid-utterance never sends its
    // `playing: false`. The hold is a deadline the keepalive refreshes, so
    // ambient comes back on its own instead of staying off forever.
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());
    state.note_self_audio(true);
    state.self_audio_busy_until_ms.store(
        savi_core::event::now_ms() - 1,
        std::sync::atomic::Ordering::Relaxed,
    );
    assert!(
        !state.ambient_should_skip("com.spotify.client", ProcessOwner::Other)
    );
    // …but our own webview is still ours, hold or no hold.
    assert!(state
        .ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::SelfApp));
}

#[test]
fn ambient_yields_to_the_browser_only_while_it_is_watching() {
    // Watching WITHOUT recording is the common case (saviCaptureEnabled
    // defaults false), and there the extension already captures the show
    // from subtitles — exactly, with real timings. Transcribing the same
    // audio would double-count both the words and the minutes.
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());
    // Idle: a browser playing something savi isn't tracking is fair game.
    assert!(!state
        .ambient_should_skip("com.google.Chrome.helper", ProcessOwner::Other));

    state.note_browser_activity();
    assert!(state
        .ambient_should_skip("com.google.Chrome.helper", ProcessOwner::Other));
    assert!(
        state.ambient_should_skip("com.apple.WebKit.GPU", ProcessOwner::Other)
    );

    // …but only the browser. Music and drill apps keep being recorded
    // through the same period — the suppression is targeted, not global.
    assert!(
        !state.ambient_should_skip("com.spotify.client", ProcessOwner::Other)
    );
    assert!(!state
        .ambient_should_skip("com.rosettastone.Learn", ProcessOwner::Other));
}

#[test]
fn the_browser_reprieve_expires() {
    // Watched lines are the heartbeat; when they stop, ambient takes the
    // browser back rather than being suppressed forever.
    let tmp = tempfile::tempdir().unwrap();
    let state = test_state(tmp.path());
    state.browser_busy_until_ms.store(
        savi_core::event::now_ms() - 1,
        std::sync::atomic::Ordering::Relaxed,
    );
    assert!(
        !state.ambient_should_skip("com.google.Chrome", ProcessOwner::Other)
    );
}

#[test]
fn default_ambient_langs_exclude_english_but_keep_every_supported_language() {
    // English has an analyzer, so without an explicit list every English
    // podcast near the machine became stored word rows. Dropping the
    // language somebody IS studying would be the worse failure, so the
    // default keeps every language savi can analyze except English — and
    // the webview narrows it to the studied one once it can sign in.
    let langs = crate::default_ambient_langs();
    for supported in ["es", "ja", "fr", "de"] {
        assert!(
            langs.contains(&supported.to_string()),
            "{supported} missing"
        );
    }
    assert!(!langs.contains(&"en".to_string()));
}

// ── AmbientSessionizer ────────────────────────────────────────────────

fn tone(secs: f32, rate: u32) -> Vec<f32> {
    (0..(secs * rate as f32) as usize)
        .map(|i| (i as f32 * 0.05).sin() * 0.5)
        .collect()
}

fn silence(secs: f32, rate: u32) -> Vec<f32> {
    vec![0.0; (secs * rate as f32) as usize]
}

/// Unwrap a gate result that must be a full transcription window.
fn window(out: Option<GateOutput>) -> SpeechWindow {
    match out {
        Some(GateOutput::Window(w)) => w,
        Some(GateOutput::Blip { .. }) => {
            panic!("expected a window, got a blip")
        }
        None => panic!("expected a window, got nothing"),
    }
}

use crate::tap::hub::TaggedChunk;

use crate::tap::AudioChunk;

use crate::transcribe::FakeTranscriber;

use savi_core::vocab::EventLog; // the `encounters` read seam

use std::sync::mpsc::SyncSender;

fn test_state(dir: &std::path::Path) -> Arc<crate::AppState> {
    let config = crate::ServerConfig {
        db_path: dir.join("savi.db"),
        library_dir: dir.to_path_buf(),
        token: "test-token".into(),
        default_lang: "es".into(),
        anki_url: "http://127.0.0.1:1".into(),
        cloud_url: String::new(),
        whisper_model: None,
        ambient_langs: vec!["es".into(), "ja".into()],
    };
    let store = crate::store::EventStore::open(&config.db_path).unwrap();
    Arc::new(crate::AppState {
        outbox: Default::default(),
        store: Mutex::new(store),
        analyzers: savi_core::analyzer::AnalyzerRegistry::new(),
        ambient_langs: std::sync::RwLock::new(config.ambient_langs.clone()),
        config,
        trust: crate::auth_jwt::TrustState::default(),
        audio_engine: crate::capture_audio::AudioEngine::new(),
        tap_factory: Box::new(|_| {
            Box::new(crate::tap::FakeCaptureSource::new(0))
        }),
        tap_hub: crate::tap::hub::TapHub::new(
            Box::new(|_| {
                Err(crate::tap::CaptureError::Unavailable("test hub".into()))
            }),
            Box::new(Vec::new),
        ),
        browser_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
        self_audio_busy_until_ms: std::sync::atomic::AtomicI64::new(0),
        fault_sink: Default::default(),
        warn_sink: Default::default(),
        audio_off_warned: Default::default(),
        event_sink: Default::default(),
    })
}

fn chunk_event(bundle: &str, samples: Vec<f32>, at_ms: i64) -> AmbientEvent {
    owned_chunk_event(bundle, ProcessOwner::Other, samples, at_ms)
}

fn owned_chunk_event(
    bundle: &str,
    owner: ProcessOwner,
    samples: Vec<f32>,
    at_ms: i64,
) -> AmbientEvent {
    AmbientEvent::Chunk(TaggedChunk {
        bundle_id: bundle.into(),
        owner,
        chunk: AudioChunk {
            samples,
            sample_rate_hz: 16_000,
            source_app: Some(bundle.into()),
            captured_at_ms: at_ms,
        },
    })
}

fn engine_fixture(
    script: Vec<(&str, &str)>,
) -> (
    Arc<crate::AppState>,
    Arc<FakeTranscriber>,
    SyncSender<AmbientEvent>,
    AmbientHandle,
    tempfile::TempDir,
) {
    let dir = tempfile::tempdir().unwrap();
    let state = test_state(dir.path());
    let transcriber = Arc::new(FakeTranscriber::new(script));
    let (tx, rx) = std::sync::mpsc::sync_channel(64);
    let handle = start_ambient_engine(state.clone(), transcriber.clone(), rx);
    (state, transcriber, tx, handle, dir)
}

fn wait_until<F: FnMut() -> bool>(what: &str, mut cond: F) {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while !cond() {
        assert!(
            std::time::Instant::now() < deadline,
            "timed out waiting for {what}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

mod engine;
mod sessionizer;
mod speech_gate;
