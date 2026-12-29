use super::*;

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
pub(super) fn install_capture_fault_alerts(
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
pub(super) fn install_capture_warning_relay(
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
pub(super) fn install_capture_event_relay(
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
