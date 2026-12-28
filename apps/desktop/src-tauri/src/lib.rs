mod cloud_sync;
mod review_preparation;

use std::path::PathBuf;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, WindowEvent,
};

#[derive(serde::Serialize)]
struct PackStatus {
    bytes: u64,
    ready: bool,
}

#[tauri::command]
async fn language_pack(
    lang: String,
    download: bool,
) -> Result<Option<PackStatus>, String> {
    let Some(pack) = savi_daemon::language_packs::required(&lang) else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        if download {
            pack.install(|url| {
                let response = ureq::AgentBuilder::new()
                    .redirects(0)
                    .timeout(std::time::Duration::from_secs(90))
                    .build()
                    .get(url)
                    .call()
                    .map_err(std::io::Error::other)?;
                if response.status() != 200 {
                    return Err(std::io::Error::other("unexpected status"));
                }
                Ok(response.into_reader())
            })
            .map_err(|e| e.to_string())?;
        }
        Ok(Some(PackStatus {
            bytes: pack.bytes(),
            ready: pack.ready(),
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_today_stats() -> savi_daemon::stats::TodayStats {
    savi_daemon::stats::fake_today_stats()
}

// ── Did the last run end on its own terms? ────────────────────────────────
//
// A crash reports NOTHING. When the daemon took the whole process down with
// STATUS_STACK_BUFFER_OVERRUN — freeing a stack pointer the first time it
// tapped a process — analytics recorded silence: no event, no exception, no
// trace that anything had gone wrong, while capture simply never worked. A
// process cannot file its own death certificate, so the next start does it.
//
// A marker file written at startup and removed on a clean exit. Finding one
// still there means the previous run did not get to remove it. That covers a
// force-quit as well as a crash, which is why the event says "did not exit
// cleanly" rather than "crashed" — the honest claim, and still the one worth
// alerting on, because neither should be common.
const UNCLEAN_MARKER: &str = "running.marker";

/// What the previous run left behind, resolved once at startup so the webview
/// can report it whenever it is ready (see `take_previous_unclean_exit`).
#[derive(Default)]
struct PreviousExit(std::sync::Mutex<Option<String>>);

/// Read + clear any marker, then stake a fresh one for this run.
fn claim_run_marker(
    config_dir: &std::path::Path,
    version: &str,
) -> Option<String> {
    let path = config_dir.join(UNCLEAN_MARKER);
    // Whatever version wrote it, so a crash can be attributed to a release
    // rather than merely counted.
    // An empty file is a marker whose write did not finish; it proves a run
    // happened but names no version, and reporting `previous_version: ""`
    // would be worse than reporting nothing.
    let previous = std::fs::read_to_string(&path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Err(e) = std::fs::write(&path, version) {
        eprintln!(
            "savi: could not write the run marker ({e}); an unclean exit \
             will go unreported"
        );
    }
    previous
}

fn clear_run_marker(config_dir: &std::path::Path) {
    let path = config_dir.join(UNCLEAN_MARKER);
    if let Err(e) = std::fs::remove_file(&path) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!(
                "savi: could not clear the run marker ({e}); the next \
                 start will report a false unclean exit"
            );
        }
    }
}

/// The version that was running when the previous session ended badly, if it
/// did. Takes it: reporting is once, not once per webview reload.
#[tauri::command]
fn take_previous_unclean_exit(
    state: tauri::State<PreviousExit>,
) -> Option<String> {
    state.0.lock().ok()?.take()
}

/// Dev capture test: a snippet recorded into memory and handed straight to
/// the webview for Web Audio playback. Never written to disk and never
/// synced — raw audio must not outlive this round trip.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordedSnippet {
    sample_rate_hz: u32,
    /// Little-endian f32 mono samples, base64-encoded (compact enough for
    /// IPC; ~1.3 MB for 5 s at 48 kHz).
    samples_b64: String,
}

/// One recording at a time: a second tap would just duplicate the mixdown.
static RECORDING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
async fn record_system_audio(seconds: f32) -> Result<RecordedSnippet, String> {
    use base64::Engine as _;
    use std::sync::atomic::Ordering;

    if !seconds.is_finite() {
        return Err("seconds must be a finite number".into());
    }
    let seconds = seconds.clamp(0.5, 15.0);
    if RECORDING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("a recording is already in progress".into());
    }
    // Whichever whole-system source this OS has (Core Audio tap on macOS,
    // WASAPI loopback on Windows); `system_source` is the error on one that
    // has none, so the shell needs no `cfg` of its own.
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut source = savi_daemon::tap::system_source()?;
        savi_daemon::tap::record_snippet(
            source.as_mut(),
            std::time::Duration::from_secs_f32(seconds),
        )
    })
    .await;
    RECORDING.store(false, Ordering::SeqCst);
    let snippet = result
        .map_err(|e| format!("recording task failed: {e}"))?
        .map_err(|e| e.to_string())?;

    let mut bytes = Vec::with_capacity(snippet.samples.len() * 4);
    for sample in &snippet.samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    Ok(RecordedSnippet {
        sample_rate_hz: snippet.sample_rate_hz,
        samples_b64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// Daemon settings persisted in the app config dir. First run generates a
/// token and sensible paths; users edit the JSON to add TLS cert paths
/// (scripts/operations/setup-tls.sh) or point at a player build.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct DaemonSettings {
    port: u16,
    token: String,
    library_dir: PathBuf,
    db_path: PathBuf,
    default_lang: String,
    anki_url: String,
    /// The cloud AI proxy base URL (SV-16); the daemon relays the owner's JWT
    /// here for LLM completions. Defaulted so pre-existing daemon.json files
    /// load.
    #[serde(default = "default_cloud_url")]
    cloud_url: String,
    tls_cert: Option<PathBuf>,
    tls_key: Option<PathBuf>,
    static_dir: Option<PathBuf>,
    /// GGML whisper model for ambient exposure. Unset (the default) resolves
    /// to `<app-data>/models/ggml-small.bin`, which `auto_download_model`
    /// fetches on first run if it isn't there.
    #[serde(default)]
    whisper_model: Option<PathBuf>,
    /// Fetch the speech model in the background when it's missing. On by
    /// default: ambient capture is a headline feature and a silent "off"
    /// because a file wasn't there is a bad first run. Set false to keep the
    /// ~466 MB off a metered connection and install it by hand.
    #[serde(default = "default_true")]
    auto_download_model: bool,
}

fn default_true() -> bool {
    true
}

/// Where the model comes from, and the floor a plausible one clears.
///
/// `small` is the size/quality knee for this job: `base` mishears enough
/// Spanish to poison vocabulary data, `medium` triples the download and the
/// per-window latency for a transcript nobody reads directly.
const WHISPER_MODEL_URL: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin";
const WHISPER_MODEL_MIN_BYTES: u64 = 100 * 1024 * 1024;

/// Download the speech model in the background.
///
/// Deliberately the SHELL's job, not the daemon's. The daemon is built to make
/// no outbound requests at all (it doesn't even fetch JWKS — the webview
/// provisions those), and a 466 MB HTTP client is not the thing to put in it.
/// The shell already owns the app-data directory and already resolves this
/// path before handing it over, so the responsibility is where it was anyway.
fn spawn_model_download(dest: PathBuf) {
    std::thread::spawn(move || match download_model(&dest) {
        Ok(bytes) => eprintln!(
            "savi: whisper model ready ({bytes} bytes) — \
             ambient capture will start shortly"
        ),
        Err(e) => eprintln!(
            "savi: whisper model download failed ({e}); ambient stays off. \
                 Drop a GGML model at {} to enable it.",
            dest.display()
        ),
    });
}

fn download_model(
    dest: &std::path::Path,
) -> Result<u64, Box<dyn std::error::Error>> {
    if dest.exists() {
        return Ok(0);
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // Write beside the target, then rename. The daemon polls for the FINAL
    // name, so an interrupted download is never visible under it — without
    // this, a half-written file would look like a valid model forever and
    // ambient would fail on every start with a confusing whisper error.
    let part = dest.with_extension("part");
    eprintln!(
        "savi: downloading whisper model (~466 MB, one time) → {}",
        dest.display()
    );

    let response = ureq::get(WHISPER_MODEL_URL).call()?;
    let expected: Option<u64> = response
        .header("content-length")
        .and_then(|v| v.parse::<u64>().ok());

    let mut reader = response.into_reader();
    let mut file = std::fs::File::create(&part)?;
    let written = std::io::copy(&mut reader, &mut file)?;
    file.sync_all()?;
    drop(file);

    let fail = |msg: String| -> Box<dyn std::error::Error> {
        let _ = std::fs::remove_file(&part);
        msg.into()
    };
    if let Some(expected) = expected {
        if written != expected {
            return Err(fail(format!(
                "truncated at {written} of {expected} bytes"
            )));
        }
    }
    // An HTML error page or a redirect stub would sail through the length
    // check by agreeing with its own (tiny) content-length.
    if written < WHISPER_MODEL_MIN_BYTES {
        return Err(fail(format!(
            "implausibly small ({written} bytes) — not a model"
        )));
    }

    std::fs::rename(&part, dest)?;
    Ok(written)
}

fn default_cloud_url() -> String {
    "https://savi.tianxiaocao.com".into()
}

impl DaemonSettings {
    fn load_or_create(
        config_dir: &std::path::Path,
        data_dir: &std::path::Path,
    ) -> std::io::Result<Self> {
        std::fs::create_dir_all(config_dir)?;
        let path = config_dir.join("daemon.json");
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(settings) = serde_json::from_str(&raw) {
                return Ok(settings);
            }
        }
        let library_dir = data_dir.join("library");
        std::fs::create_dir_all(&library_dir)?;
        let settings = Self {
            port: 4030,
            token: savi_daemon::generate_token(),
            library_dir: library_dir.clone(),
            db_path: data_dir.join("savi.db"),
            default_lang: "ja".into(),
            anki_url: "http://127.0.0.1:8765".into(),
            cloud_url: default_cloud_url(),
            tls_cert: None,
            tls_key: None,
            static_dir: None,
            whisper_model: None,
            auto_download_model: true,
        };
        std::fs::write(&path, serde_json::to_string_pretty(&settings)?)?;
        Ok(settings)
    }
}

/// The embedded daemon's connection info, handed to the webview over IPC
/// (`get_server_info`) — the Rust side is the only party that knows which
/// port the daemon actually bound.
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ServerInfo {
    url: String,
    token: String,
    tls: bool,
}

/// The daemon binds only to IPv4 loopback. Do not advertise `localhost`: a
/// client may resolve that to `::1` first, where there is intentionally no
/// listener, and report a healthy daemon as unreachable.
fn daemon_url(scheme: &str, port: u16) -> String {
    format!("{scheme}://127.0.0.1:{port}")
}

/// Candidate ports, most-preferred first: 4030 ("Savi" ASCII-sum ×10, the
/// default), 4350 ("savi"), 3070 ("SAVI"), 6880 ("Khalifa"), 8290 ("Tianxiao").
/// None are registered or common local-dev ports. The browser extension probes
/// the SAME list to discover the daemon — keep them in sync.
const PORT_CANDIDATES: [u16; 5] = [4030, 4350, 3070, 6880, 8290];

/// Port fallback: prefer the configured port, then walk the candidate family —
/// another program may already own one. Everything downstream (ServerInfo →
/// the webview; the extension's health probe) uses the CHOSEN port. Bind-tests
/// with a throwaway listener on the same loopback address the daemon binds;
/// the instant between drop and the daemon's own bind is a tolerable race on
/// a local machine.
fn pick_port(preferred: u16) -> u16 {
    // Configured port → the named family → preferred+1..+5 as a last resort.
    let walk = std::iter::once(preferred)
        .chain(PORT_CANDIDATES.into_iter().filter(move |p| *p != preferred))
        .chain((1..=5u16).map(move |off| preferred.saturating_add(off)));
    for candidate in walk {
        if std::net::TcpListener::bind(("127.0.0.1", candidate)).is_ok() {
            if candidate != preferred {
                eprintln!(
                    "[savi] port {preferred} is taken — daemon moving to \
                     {candidate}"
                );
            }
            return candidate;
        }
    }
    eprintln!("[savi] all candidate ports taken — trying {preferred} anyway");
    preferred
}

#[tauri::command]
fn get_server_info(state: tauri::State<ServerInfo>) -> ServerInfo {
    state.inner().clone()
}

// ── Cloud sync session hand-over (savi#40) ─────────────────────────────────
//
// The outbox drain runs on a SHELL-side tokio loop (cloud_sync.rs) because the
// webview's timers suspend whenever the window hides — which, for a tray app,
// is most of its life. The webview still owns the Supabase session; these two
// commands are how each fresh token reaches the loop (on sign-in and on every
// ~hourly refresh), and how sign-out stops it. Memory only — the shell never
// writes the token anywhere.

#[tauri::command]
fn sync_configure_cloud_base(
    daemon: tauri::State<std::sync::Arc<savi_daemon::AppState>>,
    cloud_base: String,
) -> bool {
    let Ok(url) = tauri_plugin_http::reqwest::Url::parse(&cloud_base) else {
        return false;
    };
    url.host().is_some()
        && matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && daemon.outbox.configure_cloud_base(&cloud_base)
}

#[tauri::command]
fn sync_set_session(
    state: tauri::State<std::sync::Arc<cloud_sync::SyncState>>,
    daemon: tauri::State<std::sync::Arc<savi_daemon::AppState>>,
    access_token: String,
    expires_at: Option<i64>,
    cloud_base: String,
    user_id: String,
) -> bool {
    if !daemon.outbox.matches_cloud_base(&cloud_base) {
        state.clear();
        return false;
    }
    if !daemon.trust.matches_account(&access_token, &user_id) {
        state.clear();
        daemon.outbox.provisioning(user_id);
        return false;
    }
    state.set(access_token, expires_at, cloud_base, &user_id);
    true
}

#[tauri::command]
fn sync_clear_session(
    state: tauri::State<std::sync::Arc<cloud_sync::SyncState>>,
) {
    state.clear();
}

/// Drive-cycle outcomes from the webview's upload loop, surfaced on stderr.
/// The loop's failures were completely invisible (a cycle that fails 33
/// uploads reports nothing anywhere — the status drawer shows only notes and
/// waiting/kept counts), which is how "Drive sync has never uploaded a single
/// file" went unnoticed since Aug 8. The webview only calls this for cycles
/// where something happened or failed, so this stays quiet in the steady state.
#[tauri::command]
fn log_drive_cycle(line: String) {
    // Sanitized by the caller (counts + error class, no episode names), but
    // cap it anyway — this goes to a shared terminal.
    let line = truncate_for_log(line, 500);
    eprintln!("[savi] drive sync: {line}");
}

fn truncate_for_log(mut line: String, max_bytes: usize) -> String {
    if line.len() <= max_bytes {
        return line;
    }
    let mut boundary = max_bytes;
    while !line.is_char_boundary(boundary) {
        boundary -= 1;
    }
    line.truncate(boundary);
    line
}

/// Loopback destinations appended to any user-set `NO_PROXY` list.
const NO_PROXY_LOOPBACK: &str = "localhost,127.0.0.1,::1";

fn merged_no_proxy(existing: &str) -> String {
    if existing.trim().is_empty() {
        NO_PROXY_LOOPBACK.to_string()
    } else {
        format!("{existing},{NO_PROXY_LOOPBACK}")
    }
}

/// Exempt loopback from any proxy for this process's outbound HTTP.
///
/// The webview's fetches run through the Tauri HTTP plugin (reqwest), whose
/// macOS system-proxy detection (hyper-util) reads the VPN client's HTTP(S)
/// proxy from SystemConfiguration but NOT its ExceptionsList — so with a VPN
/// up, requests to the EMBEDDED DAEMON at localhost get sent to the proxy,
/// which refuses loopback ("couldn't reach the server (localhost:4030)").
/// `NO_PROXY` IS honored, and only env-config carries a bypass list, so set
/// it before any client exists. Loopback never legitimately needs a proxy;
/// non-local traffic (cloud, Drive) still uses the system proxy as intended.
fn exempt_loopback_from_proxy() {
    let existing = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    std::env::set_var("NO_PROXY", merged_no_proxy(&existing));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Make a capture that has stopped recording impossible to miss.
///
/// A disk-full (or an unwritable library) kills recording while everything
/// else goes on looking normal: the extension still says "recording", the tap
/// still runs, and the samples go nowhere. The founder lost an episode to that,
/// and the only evidence was stderr in a terminal.
///
/// So: a native error dialog AND a request for the user's attention. Savi is a
/// tray app people deliberately forget about; a toast inside a webview nobody
/// has open would be no better than the log line it replaces.
///
/// The attention request is the part that differs by platform, and the dialog
/// is what makes that difference not matter:
///
/// - **macOS** bounces the dock icon, and `Critical` keeps it bouncing until
///   the app is activated — exactly the semantics wanted here.
/// - **Windows** flashes the taskbar button instead, which needs a window to
///   flash: when Savi is closed to the tray there is none, and the request is
///   a no-op. The dialog covers that case on its own — it is parentless, so it
///   appears (with its own taskbar entry) whether or not a window is open.
///
/// The daemon rate-limits these, so this cannot become a dialog storm.
fn install_capture_fault_alerts(
    app: tauri::AppHandle,
    state: &std::sync::Arc<savi_daemon::AppState>,
) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    state.set_fault_sink(std::sync::Arc::new(
        move |fault: savi_daemon::CaptureFault| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.request_user_attention(Some(
                    tauri::UserAttentionType::Critical,
                ));
            }
            // Non-blocking: this runs on the daemon's audio thread, and
            // `blocking_show` from a non-main thread would park it (taking the
            // recorder with it) until the user clicked.
            app.dialog()
                .message(fault.detail.replace("Savi", "Soak"))
                .kind(MessageDialogKind::Error)
                .title(fault.title.replacen("Savi", "Soak", 1))
                .show(|_| {});
        },
    ));
}

/// Relay capture WARNINGS (suspicious-but-not-fatal diagnostics, e.g. a
/// finish that kept 3 seconds of a 24-minute watch) to the webview, which
/// `console.error`s the human line and forwards code + numbers to analytics.
/// Deliberately not a dialog: nothing needs the user's hand, it needs their
/// (and PostHog's) attention.
fn install_capture_warning_relay(
    app: tauri::AppHandle,
    state: &std::sync::Arc<savi_daemon::AppState>,
) {
    use tauri::Emitter;
    state.set_warn_sink(std::sync::Arc::new(
        move |warning: savi_daemon::CaptureWarning| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.emit("savi://capture-warning", &warning);
            }
        },
    ));
}

/// Relay routine capture-lifecycle facts (armed, stored, stored-with-no-audio,
/// fault) to the webview, which hands them to PostHog.
///
/// Same shape as the warning relay and for the same reason: `packages/ui` and
/// the daemon must not know a vendor exists. Unlike warnings these are NOT
/// `console.error`ed — nothing is wrong — and unlike the stderr lines they
/// carry codes and numbers only.
///
/// Platform-agnostic on purpose: closing the window HIDES it
/// (`WindowEvent::CloseRequested` → `hide()` + `prevent_close()`) rather than
/// destroying it, so the webview is alive to receive these on Windows and
/// macOS alike, including while Savi sits in the tray — which is when captures
/// actually happen.
fn install_capture_event_relay(
    app: tauri::AppHandle,
    state: &std::sync::Arc<savi_daemon::AppState>,
) {
    use tauri::Emitter;
    state.set_event_sink(std::sync::Arc::new(
        move |event: savi_daemon::CaptureEvent| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.emit("savi://capture-event", &event);
            }
        },
    ));
}

pub fn run() {
    exempt_loopback_from_proxy();
    tauri::Builder::default()
        // Rust-side fetch so the webview's cloud + daemon calls bypass CORS.
        .plugin(tauri_plugin_http::init())
        // Open external URLs (Drive OAuth consent) in the system browser.
        .plugin(tauri_plugin_opener::init())
        // Native error dialogs for capture faults (Rust-side; see
        // `install_capture_fault_alerts`).
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_today_stats,
            set_background_listening,
            language_pack,
            record_system_audio,
            get_server_info,
            take_previous_unclean_exit,
            sync_configure_cloud_base,
            sync_set_session,
            sync_clear_session,
            log_drive_cycle
        ])
        .setup(|app| {
            // ── Bundled tools: ffmpeg/ffprobe ship WITH the app ──────────
            //
            // Without ffprobe the daemon records every audio segment
            // faithfully and then discards the lot, because measuring a
            // segment is how it proves the segment is readable — the user
            // gets "recorded 2 audio segment(s) and kept none" and a
            // subtitles-only episode. Requiring a system ffmpeg is fine for
            // a developer and not something to ask of anyone we ship to.
            //
            // `externalBin` puts the sidecars next to this executable, so
            // that directory IS the tools directory. The daemon takes it
            // from the environment rather than a Tauri call, because it must
            // not depend on Tauri (it also runs headless) — and it falls back
            // to PATH when nothing is bundled, which is what keeps
            // `cargo run` and `brew install ffmpeg` working unchanged.
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    // SAFETY-adjacent: set before any daemon thread starts, so
                    // no other thread can be reading the environment yet.
                    std::env::set_var(savi_daemon::proc::TOOLS_DIR_ENV, dir);
                }
            }

            // ── Daemon: the always-on server the whole design hangs off ──
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            savi_daemon::language_packs::configure(
                data_dir.join("language-packs"),
            )
            .map_err(|_| "language pack directory already configured")?;
            // Dogfood builds of the retired shared-sign-in branch published the
            // account's access token to session.json here. That design is gone
            // (the extension owns its sign-in now), but the file it left behind
            // is a live credential on disk — delete it on every boot until no
            // machine can have one.
            let _ = std::fs::remove_file(config_dir.join("session.json"));

            // Before anything else can crash: stake this run's marker and pick
            // up whatever the previous one left. Held for the webview to ask
            // for, rather than emitted now — nothing is listening this early.
            let previous_unclean =
                claim_run_marker(&config_dir, env!("CARGO_PKG_VERSION"));
            if let Some(version) = &previous_unclean {
                eprintln!(
                    "savi: the previous run (v{version}) did not exit cleanly \
                         — reporting it once"
                );
            }
            app.manage(PreviousExit(std::sync::Mutex::new(previous_unclean)));
            let settings =
                DaemonSettings::load_or_create(&config_dir, &data_dir)?;

            let tls = match (&settings.tls_cert, &settings.tls_key) {
                (Some(c), Some(k)) => Some((c.clone(), k.clone())),
                _ => None,
            };
            let scheme = if tls.is_some() { "https" } else { "http" };
            let port = pick_port(settings.port);
            let info = ServerInfo {
                url: daemon_url(scheme, port),
                token: settings.token.clone(),
                tls: tls.is_some(),
            };
            // The sync loop talks to the daemon over the same URL + LAN token
            // the webview gets — keep the copies before `info` is managed.
            let daemon_base = info.url.clone();
            let daemon_token = info.token.clone();
            app.manage(info);

            // SAVI_CLOUD_URL overrides the stored setting (e.g.
            // dev:local:desktop pointing the AI proxy at a local cloud);
            // otherwise use the setting.
            let cloud_url = std::env::var("SAVI_CLOUD_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| settings.cloud_url.clone());
            // Ambient exposure model: the explicit setting wins, else the
            // conventional drop location. Note this is now the EXPECTED path
            // whether or not the file is there yet — the daemon waits for it,
            // and the download below may still be running.
            let whisper_model = settings.whisper_model.clone().or_else(|| {
                app.path()
                    .app_data_dir()
                    .ok()
                    .map(|d| d.join("models").join("ggml-small.bin"))
            });
            if let Some(model) = whisper_model.clone() {
                if !model.exists() && settings.auto_download_model {
                    spawn_model_download(model);
                }
            }
            let server_config = savi_daemon::ServerConfig {
                library_dir: settings.library_dir.clone(),
                db_path: settings.db_path.clone(),
                token: settings.token.clone(),
                default_lang: settings.default_lang.clone(),
                anki_url: settings.anki_url.clone(),
                cloud_url,
                whisper_model,
                // Not exposed in daemon.json yet: the default (every analyzed
                // language except English) is right for both builders, and a
                // wrong value here silently drops the language you study.
                ambient_langs: savi_daemon::default_ambient_langs_public(),
            };
            let state = savi_daemon::AppState::new(server_config)
                .map_err(|e| format!("daemon state: {e}"))?;
            state.outbox.clear();
            state.tap_hub.set_ambient_enabled(false);
            app.manage(state.tap_hub.clone());
            app.manage(state.clone());
            let sync_state = std::sync::Arc::new(cloud_sync::SyncState::new(
                state.outbox.clone(),
            ));
            install_capture_fault_alerts(app.handle().clone(), &state);
            install_capture_warning_relay(app.handle().clone(), &state);
            // AFTER the fault sink: the fault relay captures the event sink to
            // raise `capture_fault`, and reads it when a fault fires — so the
            // order here does not matter, but installing analytics last keeps
            // the reading order the same as the reporting order.
            install_capture_event_relay(app.handle().clone(), &state);
            let addr: std::net::SocketAddr = ([127, 0, 0, 1], port).into();
            let static_dir = settings.static_dir.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) =
                    savi_daemon::serve(state, addr, tls, static_dir).await
                {
                    eprintln!("[savi] daemon exited: {e}");
                }
            });
            // The cloud-sync status line (savi#40's "surface the queue"): a
            // disabled, read-only row the sync loop rewrites, so "N events
            // waiting" is one tray click away instead of invisible. The wedge
            // this answers sat unnoticed for three weeks precisely because an
            // idle courier and a healthy one looked identical.
            let sync_status_i = MenuItem::with_id(
                app,
                "sync-status",
                "Cloud sync: starting…",
                false,
                None::<&str>,
            )?;
            let show_i = MenuItem::with_id(
                app,
                "show",
                "Show Soak",
                true,
                None::<&str>,
            )?;
            let quit_i =
                MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu =
                Menu::with_items(app, &[&sync_status_i, &show_i, &quit_i])?;
            TrayIconBuilder::with_id("savi-tray")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // ── Cloud sync: the shell's loop, not the webview's (savi#40) ──
            // Runs for the life of the process; drains once the webview hands
            // a session over (`sync_set_session`), and keeps draining with the
            // window hidden — which is when a tray app actually lives.
            app.manage(sync_state.clone());
            review_preparation::spawn(
                app.handle().clone(),
                daemon_base.clone(),
                daemon_token.clone(),
                sync_state.clone(),
                data_dir.join("review-content-revisions.json"),
            );
            cloud_sync::spawn_loop(
                app.handle().clone(),
                daemon_base,
                daemon_token,
                sync_state,
                sync_status_i,
            );

            Ok(())
        })
        // Closing the window hides to tray; the app keeps running.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            match event {
                // The clean-exit half of the marker. Anything that skips this —
                // a crash, a kill, a power cut — leaves the marker behind, and
                // the next start reports it once.
                tauri::RunEvent::Exit => {
                    if let Ok(dir) = app.path().app_config_dir() {
                        clear_run_marker(&dir);
                    }
                }
                // macOS Dock click while no window is visible. Closing the
                // window HIDES it (see CloseRequested above), and a hidden
                // NSWindow does not come back on app activation by itself —
                // without this, the Dock icon is a dead button and the tray
                // menu is the only way back in.
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen { .. } => {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.unminimize();
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod run_marker_tests {
    use super::{claim_run_marker, clear_run_marker, UNCLEAN_MARKER};

    /// The whole mechanism exists to fire exactly once after a bad exit, so
    /// both halves are worth pinning: a mechanism that never fires reports the
    /// same silence it was built to end.
    #[test]
    fn a_clean_run_reports_nothing_and_a_dirty_one_reports_its_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(UNCLEAN_MARKER);

        // First ever start: nothing to report, and a marker is staked.
        assert_eq!(claim_run_marker(dir.path(), "0.51.13"), None);
        assert!(
            path.exists(),
            "this run must leave a marker to be judged by"
        );

        // Exited cleanly, so the next start finds nothing.
        clear_run_marker(dir.path());
        assert!(!path.exists());
        assert_eq!(claim_run_marker(dir.path(), "0.51.14"), None);

        // ...and this one did NOT clear it. The next start says which version
        // died, which is the difference between a count and a cause.
        assert_eq!(
            claim_run_marker(dir.path(), "0.51.15").as_deref(),
            Some("0.51.14")
        );
        // Reported once: the marker now names the CURRENT run, so a restart
        // after a clean exit is not blamed for the old crash.
        clear_run_marker(dir.path());
        assert_eq!(claim_run_marker(dir.path(), "0.51.16"), None);
    }

    #[test]
    fn a_marker_with_no_version_in_it_is_not_reported_as_an_empty_version() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(UNCLEAN_MARKER), "  \n").unwrap();
        assert_eq!(
            claim_run_marker(dir.path(), "0.51.13"),
            None,
            "an unfinished write names no version, and \"\" is not a version",
        );
    }

    /// Clearing what is not there is the ordinary case on a first run.
    #[test]
    fn clearing_a_marker_that_was_never_written_is_not_an_error() {
        let dir = tempfile::tempdir().unwrap();
        clear_run_marker(dir.path()); // must not panic
        assert!(!dir.path().join(UNCLEAN_MARKER).exists());
    }
}

#[cfg(test)]
mod no_proxy_tests {
    use super::{daemon_url, merged_no_proxy};

    #[test]
    fn daemon_url_matches_the_ipv4_only_listener() {
        assert_eq!(daemon_url("http", 4030), "http://127.0.0.1:4030");
        assert_eq!(daemon_url("https", 4350), "https://127.0.0.1:4350");
    }

    #[test]
    fn empty_becomes_loopback_list() {
        assert_eq!(merged_no_proxy(""), "localhost,127.0.0.1,::1");
        assert_eq!(merged_no_proxy("   "), "localhost,127.0.0.1,::1");
    }

    #[test]
    fn user_list_is_kept_and_loopback_appended() {
        assert_eq!(
            merged_no_proxy("internal.corp,10.0.0.0/8"),
            "internal.corp,10.0.0.0/8,localhost,127.0.0.1,::1"
        );
    }
}

#[cfg(test)]
mod log_tests {
    use super::truncate_for_log;

    #[test]
    fn truncates_utf8_only_at_a_character_boundary() {
        let line = format!("{}界tail", "a".repeat(499));
        let truncated = truncate_for_log(line, 500);
        assert_eq!(truncated, "a".repeat(499));
        assert!(truncated.len() <= 500);
    }
}

#[tauri::command]
fn set_background_listening(
    hub: tauri::State<'_, std::sync::Arc<savi_daemon::tap::hub::TapHub>>,
    enabled: bool,
) {
    hub.set_ambient_enabled(enabled);
}
