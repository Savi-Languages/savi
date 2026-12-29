#[path = "desktop/capture_events.rs"]
mod capture_events;
#[path = "desktop/connection.rs"]
mod connection;
#[path = "desktop/diagnostics.rs"]
mod diagnostics;
#[path = "desktop/run_marker.rs"]
mod run_marker;
#[path = "desktop/settings.rs"]
mod settings;

use capture_events::{
    install_capture_event_relay, install_capture_fault_alerts,
    install_capture_warning_relay,
};
use connection::{
    daemon_url, exempt_loopback_from_proxy, merged_no_proxy, pick_port,
};
use diagnostics::truncate_for_log;
#[cfg(test)]
use run_marker::UNCLEAN_MARKER;
use run_marker::{claim_run_marker, clear_run_marker};
use settings::{spawn_model_download, DaemonSettings};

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

/// What the previous run left behind, resolved once at startup so the webview
/// can report it whenever it is ready (see `take_previous_unclean_exit`).
#[derive(Default)]
struct PreviousExit(std::sync::Mutex<Option<String>>);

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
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
#[path = "desktop/run_marker_tests.rs"]
mod run_marker_tests;

#[cfg(test)]
#[path = "desktop/no_proxy_tests.rs"]
mod no_proxy_tests;

#[cfg(test)]
#[path = "desktop/log_tests.rs"]
mod log_tests;

#[tauri::command]
fn set_background_listening(
    hub: tauri::State<'_, std::sync::Arc<savi_daemon::tap::hub::TapHub>>,
    enabled: bool,
) {
    hub.set_ambient_enabled(enabled);
}
