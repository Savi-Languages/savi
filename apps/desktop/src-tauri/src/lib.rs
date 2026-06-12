use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, WindowEvent,
};

#[tauri::command]
fn get_today_stats() -> savi_core::stats::TodayStats {
    savi_core::stats::fake_today_stats()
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
            let mut source = savi_core::capture::CoreAudioTapSource::new();
            savi_core::capture::record_snippet(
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![get_today_stats, record_system_audio])
        .setup(|app| {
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
