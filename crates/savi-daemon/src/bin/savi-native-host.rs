//! Native-messaging host: answers the browser extension's request for the
//! current account token.
//!
//! The BROWSER launches this — never the user, and never the daemon. Chrome
//! only launches it for the extension IDs listed in the host manifest it was
//! installed with, which is what makes this channel safe to hand a credential
//! over (see `savi_daemon::native_host` for why an HTTP endpoint wouldn't be).
//!
//! Protocol: read one framed JSON request on stdin, write one framed JSON
//! response on stdout, exit. `sendNativeMessage` on the extension side spawns
//! us per call, so there is no long-lived process and nothing to leak.
//!
//! stdout is RESERVED for frames — anything else printed there corrupts the
//! stream and the extension sees a protocol error. Diagnostics go to stderr,
//! which the browser logs.

use std::io::{Read, Write};
use std::path::PathBuf;

use savi_daemon::native_host::{load_session, read_frame, respond, write_frame, Request, Response};

/// Where the desktop app publishes the session. Overridable so a test (or a
/// second profile) can point at its own file.
fn session_path() -> PathBuf {
    if let Ok(p) = std::env::var("SAVI_SESSION_FILE") {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }

    let home = std::env::var("HOME").unwrap_or_default();
    PathBuf::from(home)
        .join("Library")
        .join("Application Support")
        .join("dev.leoncao.savi")
        .join("session.json")
}

fn main() -> std::io::Result<()> {
    let mut stdin = std::io::stdin().lock();
    let mut stdout = std::io::stdout().lock();

    let Some(frame) = read_frame(&mut stdin)? else {
        return Ok(()); // Browser closed the pipe without asking anything.
    };

    let response = match serde_json::from_slice::<Request>(&frame) {
        Ok(request) => {
            let session = load_session(&session_path());
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            respond(session.as_ref(), &request, now)
        }
        Err(e) => {
            eprintln!("savi-native-host: unparseable request: {e}");
            Response::Error {
                message: "unparseable request".into(),
            }
        }
    };

    let payload = serde_json::to_vec(&response)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    write_frame(&mut stdout, &payload)?;
    stdout.flush()
}

// Keep the unused-import lint honest about `Read`/`Write`: both are needed for
// the locked stdin/stdout handles to expose read/flush.
#[allow(dead_code)]
fn _assert_traits_used(_: &dyn Read, _: &dyn Write) {}
