// The cloud sync loop — the SHELL's clock, not the webview's (savi#40).
//
// The outbox drain used to run on a webview `setInterval` in an app whose
// resting state is a hidden tray window. macOS suspends a hidden WKWebView's
// timers, so sync ran only while the window was visible — three weeks of
// watching stayed local before anyone noticed, and every layer of the failure
// was silent. The schedule now lives here, on a tokio interval that does not
// care whether a window exists.
//
// Division of labor:
// - The WEBVIEW still owns the Supabase session (sign-in, refresh, persistence)
//   and hands each fresh access token over IPC (`sync_set_session`). The shell
//   holds it in memory only — nothing new touches disk, and the daemon stays
//   credential-free per the auth decision doc.
// - The SHELL owns the schedule and the drain itself: GET the daemon's outbox,
//   POST it to the cloud, ack the daemon — strictly in that order, so an ack
//   only ever follows a stored batch. Push is idempotent on client UUIDs, so a
//   crash between push and ack re-pushes harmlessly.
// - When the token is about to expire (or the cloud rejects it), the shell asks
//   the webview to refresh (`savi://cloud-token-stale`). Event delivery is an
//   explicit JS evaluation, which — unlike timers — runs in a hidden webview
//   (the capture-warning relay already depends on this).
// - The same clock wakes the webview's Drive upload loop (`savi://drive-tick`),
//   which is too entangled with the Drive client + settings UI to move here.

mod drain;
mod session;

pub(crate) use drain::{drain_cycle, DrainError};
#[cfg(test)]
use session::STALE_MARGIN_S;
pub use session::{CloudSession, SyncState};

use std::sync::{Arc, Mutex};

use std::time::Duration;

use tauri::menu::MenuItem;

use tauri::{AppHandle, Emitter, Manager, Wry};

use tauri_plugin_http::reqwest;

/// Drain cadence. The webview loop polled at 30s; keep it.
const POLL: Duration = Duration::from_secs(30);

/// Emit the Drive wake every Nth tick — the webview loop polled Drive at 60s,
/// and each Drive cycle costs real Google API list calls.
const DRIVE_WAKE_EVERY: u64 = 2;

pub(crate) fn now_epoch_s() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn emit_to_main(app: &AppHandle, event: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit(event, ());
    }
}

/// The tray's one-glance answer to "is my data reaching the cloud?" — the
/// wedge this replaces was invisible precisely because nothing anywhere said
/// "N events waiting". State TRANSITIONS also go to stderr (one line per
/// change, never per tick), so the dev terminal narrates "signed out → up to
/// date → retrying…" without scrolling 2 880 heartbeat lines a day.
fn set_status(status: &MenuItem<Wry>, last: &mut String, text: &str) {
    if *last != text {
        let prev = if last.is_empty() {
            "starting"
        } else {
            last.as_str()
        };
        eprintln!("[savi] cloud sync: {prev} → {text}");
        *last = text.to_string();
    }
    let _ = status.set_text(format!("Cloud sync: {text}"));
}

async fn tick(
    client: &reqwest::Client,
    app: &AppHandle,
    daemon_base: &str,
    daemon_token: &str,
    state: &SyncState,
    status: &MenuItem<Wry>,
    last_status: &mut String,
) -> bool {
    let Some(session) = state.snapshot() else {
        set_status(status, last_status, "signed out");
        return false;
    };

    if session.is_stale(now_epoch_s()) {
        emit_to_main(app, "savi://cloud-token-stale");
        set_status(status, last_status, "waiting for a fresh sign-in token");
        return true;
    }

    let mut total = 0usize;
    loop {
        match drain_cycle(client, daemon_base, daemon_token, state, &session)
            .await
        {
            Ok(0) => {
                if total > 0 {
                    eprintln!("[savi] cloud sync: pushed {total} event(s)");
                }
                set_status(status, last_status, "up to date");
                return false;
            }
            Ok(n) => total += n,
            Err(DrainError::Changed) => return false,
            Err(DrainError::Unauthorized) => {
                // The token died before its expiry said it would (revocation,
                // clock skew). Same recovery as staleness: ask the webview.
                emit_to_main(app, "savi://cloud-token-stale");
                set_status(
                    status,
                    last_status,
                    "waiting for a fresh sign-in token",
                );
                return true;
            }
            Err(e) => {
                eprintln!(
                    "[savi] cloud sync: {e} — events stay queued; \
                     retrying next tick"
                );
                set_status(status, last_status, "retrying…");
                return false;
            }
        }
    }
}

/// Spawn the loop. Runs for the life of the process: polls, drains while a
/// session is present, and rings early when the webview hands a session over.
pub fn spawn_loop(
    app: AppHandle,
    daemon_base: String,
    daemon_token: String,
    state: Arc<SyncState>,
    status: MenuItem<Wry>,
) {
    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::builder()
            // Generous on purpose: a batch of 500 once took 155s server-side,
            // and the client timeout that "protected" against that was one of
            // the three silent layers of the sync wedge (savi#38).
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(180))
            .build()
            .expect("reqwest client");
        let mut ticks: u64 = 0;
        let mut last_status = String::new();
        loop {
            let refresh_requested = tick(
                &client,
                &app,
                &daemon_base,
                &daemon_token,
                &state,
                &status,
                &mut last_status,
            )
            .await;
            // Wake the webview's Drive upload loop on the shell's clock too —
            // its own interval suspends with the hidden window just like the
            // old drain did. Harmless when nothing is listening yet.
            if ticks % DRIVE_WAKE_EVERY == 0 {
                emit_to_main(&app, "savi://drive-tick");
            }
            ticks += 1;
            if refresh_requested {
                // Ignore nudges until the backoff expires. A stale token may
                // be handed back by Supabase unchanged, and immediately
                // re-nudging here otherwise creates an unbounded refresh loop.
                tokio::time::sleep(POLL).await;
            } else {
                tokio::select! {
                    _ = tokio::time::sleep(POLL) => {}
                    _ = state.nudge.notified() => {}
                }
            }
        }
    });
}

// ── Tests ───────────────────────────────────────────────────────────────────
//
// Ports of the webview loop's vitest suite (the deleted sync.test.ts), against
// real local HTTP servers: the drain's contract — order, verbatim body, which
// bearer goes to which leg, ack discipline — survived the move to Rust.

#[cfg(test)]
mod drain_tests;
