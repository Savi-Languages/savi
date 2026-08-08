use std::path::PathBuf;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, WindowEvent,
};

#[tauri::command]
fn get_today_stats() -> savi_daemon::stats::TodayStats {
    savi_daemon::stats::fake_today_stats()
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
static RECORDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
async fn record_system_audio(seconds: f32) -> Result<RecordedSnippet, String> {
    #[cfg(target_os = "macos")]
    {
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
        let result = tauri::async_runtime::spawn_blocking(move || {
            let mut source = savi_daemon::tap::CoreAudioTapSource::new();
            savi_daemon::tap::record_snippet(
                &mut source,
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
    #[cfg(not(target_os = "macos"))]
    {
        let _ = seconds;
        Err("system-audio recording is only implemented on macOS so far".into())
    }
}

/// Daemon settings persisted in the app config dir. First run generates a
/// token and sensible paths; users edit the JSON to add TLS cert paths
/// (scripts/setup-tls.sh) or point at a player build.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct DaemonSettings {
    port: u16,
    token: String,
    library_dir: PathBuf,
    db_path: PathBuf,
    default_lang: String,
    anki_url: String,
    /// The cloud AI proxy base URL (SV-16); the daemon relays the owner's JWT
    /// here for LLM completions. Defaulted so pre-existing daemon.json files load.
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
        Ok(bytes) => eprintln!("savi: whisper model ready ({bytes} bytes) — ambient capture will start shortly"),
        Err(e) => eprintln!(
            "savi: whisper model download failed ({e}); ambient stays off. Drop a GGML model at {} to enable it.",
            dest.display()
        ),
    });
}

fn download_model(dest: &std::path::Path) -> Result<u64, Box<dyn std::error::Error>> {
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
    eprintln!("savi: downloading whisper model (~466 MB, one time) → {}", dest.display());

    let response = ureq::get(WHISPER_MODEL_URL).call()?;
    let expected: Option<u64> =
        response.header("content-length").and_then(|v| v.parse::<u64>().ok());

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
            return Err(fail(format!("truncated at {written} of {expected} bytes")));
        }
    }
    // An HTML error page or a redirect stub would sail through the length
    // check by agreeing with its own (tiny) content-length.
    if written < WHISPER_MODEL_MIN_BYTES {
        return Err(fail(format!("implausibly small ({written} bytes) — not a model")));
    }

    std::fs::rename(&part, dest)?;
    Ok(written)
}

fn default_cloud_url() -> String {
    "https://savi.tianxiaocao.com".into()
}

impl DaemonSettings {
    fn load_or_create(config_dir: &std::path::Path, data_dir: &std::path::Path) -> std::io::Result<Self> {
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
                eprintln!("[savi] port {preferred} is taken — daemon moving to {candidate}");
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

/// Publish the account's ACCESS token for the browser extension to pick up over
/// native messaging, and install the host manifest that lets it.
///
/// Only the access token is written — never the refresh token. The app stays
/// the sole refresher (GoTrue rotates refresh tokens, so a second refresher
/// would invalidate this one at random), and republishes on every session
/// change. Sign-out clears the file, so the extension's access dies with the
/// token rather than lingering.
///
/// The file is 0600: it holds a live credential, unlike the LAN token beside
/// it, which is deliberately world-readable and shared with the phone.
#[tauri::command]
fn publish_session(
    app: tauri::AppHandle,
    access_token: String,
    expires_at: i64,
    email: String,
    user_id: String,
) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("session.json");
    let payload = savi_daemon::native_host::PublishedSession {
        access_token,
        expires_at,
        email,
        user_id,
    };
    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    write_private(&path, json.as_bytes()).map_err(|e| e.to_string())
}

/// Stop publishing — the extension reads this as signed out on its next ask.
#[tauri::command]
fn clear_published_session(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let path = dir.join("session.json");
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Install the native-messaging host manifest into each Chromium browser's
/// directory. Idempotent — rewritten on every launch so the path stays correct
/// after the app moves or is rebuilt.
#[tauri::command]
fn install_native_messaging_host(extension_ids: Vec<String>) -> Result<Vec<String>, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // The host ships beside the app binary — in `tauri dev` that is
    // target/debug/, in a bundle it is the sidecar directory.
    let host = exe
        .parent()
        .ok_or_else(|| "no parent dir for the app binary".to_string())?
        .join("savi-native-host");

    if !host.exists() {
        return Err(format!("native host binary not found at {}", host.display()));
    }

    let ids: Vec<&str> = extension_ids.iter().map(String::as_str).collect();
    let manifest = savi_daemon::native_host::host_manifest(&host.to_string_lossy(), &ids);
    let body = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    let home = std::path::PathBuf::from(std::env::var("HOME").map_err(|e| e.to_string())?);

    let mut written = Vec::new();
    for path in savi_daemon::native_host::macos_manifest_paths(&home) {
        let Some(parent) = path.parent() else { continue };
        // Only install for browsers that exist: creating a NativeMessagingHosts
        // tree under a browser the user doesn't have would leave litter behind.
        if !parent.parent().map(|p| p.exists()).unwrap_or(false) {
            continue;
        }
        if std::fs::create_dir_all(parent).is_err() {
            continue;
        }
        if std::fs::write(&path, &body).is_ok() {
            written.push(path.display().to_string());
        }
    }

    Ok(written)
}

/// Write a file only the user can read. `session.json` holds a live credential.
fn write_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::File::create(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(bytes)?;
    file.sync_all()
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
/// So: a native error dialog AND a bouncing dock icon. `Critical` keeps
/// bouncing until the app is activated, which is right here — this is not a
/// notification you want to miss because you were in another window. Savi is a
/// menu-bar app people deliberately forget about; a toast inside a webview
/// nobody has open would be no better than the log line it replaces.
///
/// The daemon rate-limits these, so this cannot become a dialog storm.
fn install_capture_fault_alerts(app: tauri::AppHandle, state: &std::sync::Arc<savi_daemon::AppState>) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    state.set_fault_sink(std::sync::Arc::new(move |fault: savi_daemon::CaptureFault| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
        }
        // Non-blocking: this runs on the daemon's audio thread, and
        // `blocking_show` from a non-main thread would park it (taking the
        // recorder with it) until the user clicked.
        app.dialog()
            .message(fault.detail)
            .kind(MessageDialogKind::Error)
            .title(fault.title)
            .show(|_| {});
    }));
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
            record_system_audio,
            get_server_info,
            publish_session,
            clear_published_session,
            install_native_messaging_host
        ])
        .setup(|app| {
            // ── Daemon: the always-on server the whole design hangs off ──
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            let settings = DaemonSettings::load_or_create(&config_dir, &data_dir)?;

            let tls = match (&settings.tls_cert, &settings.tls_key) {
                (Some(c), Some(k)) => Some((c.clone(), k.clone())),
                _ => None,
            };
            let scheme = if tls.is_some() { "https" } else { "http" };
            let port = pick_port(settings.port);
            let info = ServerInfo {
                url: format!("{scheme}://localhost:{port}"),
                token: settings.token.clone(),
                tls: tls.is_some(),
            };
            app.manage(info);

            // SAVI_CLOUD_URL overrides the stored setting (e.g. dev:local:desktop
            // pointing the AI proxy at a local cloud); otherwise use the setting.
            let cloud_url = std::env::var("SAVI_CLOUD_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| settings.cloud_url.clone());
            // Ambient exposure model: the explicit setting wins, else the
            // conventional drop location. Note this is now the EXPECTED path
            // whether or not the file is there yet — the daemon waits for it,
            // and the download below may still be running.
            let whisper_model = settings.whisper_model.clone().or_else(|| {
                app.path().app_data_dir().ok().map(|d| d.join("models").join("ggml-small.bin"))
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
            install_capture_fault_alerts(app.handle().clone(), &state);
            let addr: std::net::SocketAddr = ([127, 0, 0, 1], port).into();
            let static_dir = settings.static_dir.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = savi_daemon::serve(state, addr, tls, static_dir).await {
                    eprintln!("[savi] daemon exited: {e}");
                }
            });
            let show_i = MenuItem::with_id(app, "show", "Show Savi", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;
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

            // Menu-bar-app posture: removes the dock icon and Cmd-Tab presence.
            // Deliberately off during development — enable for release builds.
            // #[cfg(target_os = "macos")]
            // app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            Ok(())
        })
        // Closing the window hides to tray; the app keeps running.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod no_proxy_tests {
    use super::merged_no_proxy;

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
