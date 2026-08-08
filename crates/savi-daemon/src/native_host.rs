//! Hand the browser extension a short-lived account token, over Chrome's
//! native-messaging channel.
//!
//! WHY NOT AN HTTP ENDPOINT ON THE DAEMON: the daemon's bearer is a static LAN
//! token that this design deliberately shares with the phone player over the
//! network (see docs/immersion-loop-design.md → Runtime topology). Serving the
//! account session behind that token would make "anything that can read
//! `.token`, or sniff it on the LAN" equivalent to the user's cloud account.
//! Native messaging avoids that entirely: the browser will only launch this
//! host for the extension IDs named in the host manifest, and nothing is
//! listening on a socket at all.
//!
//! WHY ONLY AN ACCESS TOKEN: the refresh token never leaves the desktop app.
//! GoTrue ROTATES refresh tokens, so two clients refreshing the same one
//! invalidate each other outside its brief reuse window — the extension would
//! get signed out at random. The app stays the sole refresher and republishes
//! the access token it already holds; the extension just reads the latest one.
//! That also makes sign-out real: the app stops publishing and the extension's
//! access dies with the token, in an hour at most.

use std::io::{Read, Write};

use serde::{Deserialize, Serialize};

/// Chrome refuses messages larger than 1 MB in either direction. Ours are a
/// few hundred bytes; anything near the cap is a bug or a hostile peer.
pub const MAX_MESSAGE_BYTES: usize = 1024 * 1024;

/// What the desktop app publishes for the host to read. Deliberately NOT the
/// refresh token — see the module note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishedSession {
    pub access_token: String,
    /// Unix seconds. The extension refuses to use a token past this.
    pub expires_at: i64,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub user_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    #[serde(default)]
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Response {
    /// A usable token. `expiresAt` lets the extension pre-empt expiry.
    #[serde(rename_all = "camelCase")]
    Session {
        access_token: String,
        expires_at: i64,
        email: String,
        user_id: String,
    },
    /// No session published, or the published one has already expired. The
    /// extension treats this exactly like "not signed in" and falls back to
    /// its own credentials.
    SignedOut,
    /// The request wasn't one we understand.
    #[serde(rename_all = "camelCase")]
    Error { message: String },
}

/// Answer one request.
///
/// `now` is passed in rather than read from the clock so expiry is testable.
/// An expired session answers `SignedOut` instead of handing over a token that
/// would only fail at the cloud — the extension can then fall back immediately
/// rather than after a round trip.
pub fn respond(session: Option<&PublishedSession>, request: &Request, now: i64) -> Response {
    if request.kind != "getSession" {
        return Response::Error {
            message: format!("unknown request kind '{}'", request.kind),
        };
    }

    match session {
        Some(s) if s.expires_at > now && !s.access_token.is_empty() => Response::Session {
            access_token: s.access_token.clone(),
            expires_at: s.expires_at,
            email: s.email.clone(),
            user_id: s.user_id.clone(),
        },
        _ => Response::SignedOut,
    }
}

/// Read one native-messaging frame: 4-byte NATIVE-endian length, then that many
/// bytes of UTF-8 JSON.
///
/// Chrome specifies native byte order here, not network order — a detail worth
/// stating because getting it wrong looks like a hang rather than an error.
/// `Ok(None)` means the browser closed the pipe, which is the normal way a
/// one-shot `sendNativeMessage` exchange ends.
pub fn read_frame<R: Read>(reader: &mut R) -> std::io::Result<Option<Vec<u8>>> {
    let mut len_bytes = [0u8; 4];

    match reader.read_exact(&mut len_bytes) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }

    let len = u32::from_ne_bytes(len_bytes) as usize;

    if len > MAX_MESSAGE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("frame of {len} bytes exceeds the 1MB native-messaging cap"),
        ));
    }

    let mut buf = vec![0u8; len];
    reader.read_exact(&mut buf)?;
    Ok(Some(buf))
}

/// Write one native-messaging frame.
pub fn write_frame<W: Write>(writer: &mut W, payload: &[u8]) -> std::io::Result<()> {
    if payload.len() > MAX_MESSAGE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "response exceeds the 1MB native-messaging cap",
        ));
    }

    writer.write_all(&(payload.len() as u32).to_ne_bytes())?;
    writer.write_all(payload)?;
    writer.flush()
}

/// Load the published session, treating every failure as "no session".
///
/// A missing file is the ordinary signed-out state. A malformed one is treated
/// the same rather than surfaced: the host's only job is to answer, and a
/// corrupt file must not wedge the extension into an error state it can't
/// clear by signing in again.
pub fn load_session(path: &std::path::Path) -> Option<PublishedSession> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(expires_at: i64) -> PublishedSession {
        PublishedSession {
            access_token: "jwt-abc".into(),
            expires_at,
            email: "someone@example.com".into(),
            user_id: "user-1".into(),
        }
    }

    fn get_session() -> Request {
        Request {
            kind: "getSession".into(),
        }
    }

    #[test]
    fn hands_over_a_live_session() {
        let s = session(2_000);
        assert_eq!(
            respond(Some(&s), &get_session(), 1_000),
            Response::Session {
                access_token: "jwt-abc".into(),
                expires_at: 2_000,
                email: "someone@example.com".into(),
                user_id: "user-1".into(),
            }
        );
    }

    #[test]
    fn reports_signed_out_when_nothing_is_published() {
        assert_eq!(respond(None, &get_session(), 1_000), Response::SignedOut);
    }

    #[test]
    fn an_expired_token_reads_as_signed_out() {
        // Handing over a dead token would only fail later at the cloud; the
        // extension should fall back straight away instead.
        assert_eq!(
            respond(Some(&session(999)), &get_session(), 1_000),
            Response::SignedOut
        );
        assert_eq!(
            respond(Some(&session(1_000)), &get_session(), 1_000),
            Response::SignedOut
        );
    }

    #[test]
    fn an_empty_token_reads_as_signed_out() {
        let mut s = session(2_000);
        s.access_token = String::new();
        assert_eq!(
            respond(Some(&s), &get_session(), 1_000),
            Response::SignedOut
        );
    }

    #[test]
    fn rejects_an_unknown_request_kind() {
        let r = Request {
            kind: "getRefreshToken".into(),
        };
        // Specifically: the host exposes exactly one capability. A future or
        // hostile caller asking for anything else gets nothing.
        match respond(Some(&session(2_000)), &r, 1_000) {
            Response::Error { message } => assert!(message.contains("getRefreshToken")),
            other => panic!("expected an error, got {other:?}"),
        }
    }

    #[test]
    fn frames_round_trip() {
        let mut buf = Vec::new();
        write_frame(&mut buf, br#"{"kind":"getSession"}"#).unwrap();
        // 4-byte length prefix, native endian.
        assert_eq!(buf.len(), 4 + 21);
        let mut cursor = std::io::Cursor::new(buf);
        let frame = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(frame, br#"{"kind":"getSession"}"#);
        // A closed pipe is the normal end of a one-shot exchange, not an error.
        assert_eq!(read_frame(&mut cursor).unwrap(), None);
    }

    #[test]
    fn refuses_an_oversized_declared_length() {
        // A hostile or corrupt peer must not make us allocate a huge buffer.
        let mut framed = Vec::new();
        framed.extend_from_slice(&((MAX_MESSAGE_BYTES + 1) as u32).to_ne_bytes());
        let mut cursor = std::io::Cursor::new(framed);
        assert!(read_frame(&mut cursor).is_err());
    }

    #[test]
    fn a_truncated_frame_is_an_error_not_a_silent_empty() {
        let mut framed = Vec::new();
        framed.extend_from_slice(&(64u32).to_ne_bytes());
        framed.extend_from_slice(b"only a few bytes");
        let mut cursor = std::io::Cursor::new(framed);
        assert!(read_frame(&mut cursor).is_err());
    }

    #[test]
    fn a_missing_or_corrupt_file_is_just_signed_out() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("nope.json");
        assert!(load_session(&missing).is_none());

        let corrupt = dir.path().join("session.json");
        std::fs::write(&corrupt, "{not json").unwrap();
        assert!(load_session(&corrupt).is_none());
    }

    #[test]
    fn loads_what_the_app_publishes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.json");
        std::fs::write(&path, serde_json::to_string(&session(4_000)).unwrap()).unwrap();
        assert_eq!(load_session(&path), Some(session(4_000)));
    }

    #[test]
    fn the_published_shape_never_carries_a_refresh_token() {
        // The guarantee this whole design rests on, asserted rather than
        // assumed: if someone adds a refresh token to the struct, this fails.
        let json = serde_json::to_string(&session(4_000)).unwrap();
        assert!(!json.to_lowercase().contains("refresh"));
    }
}

// ── Host installation ───────────────────────────────────────────────────
//
// The browser only launches this host for extensions named here, so the
// manifest IS the access-control list. It has to be written where each
// browser looks, which differs per browser and per platform.

/// The host name the extension passes to `sendNativeMessage`. Must match the
/// manifest filename, or the browser reports "host not found".
pub const HOST_NAME: &str = "dev.leoncao.savi";

/// Build the native-messaging host manifest.
///
/// `allowed_origins` is the whole security boundary: only these extension IDs
/// can make the browser launch the host. An empty list would install a host
/// nothing may use, so callers must supply at least savi's own ID.
pub fn host_manifest(exe_path: &str, extension_ids: &[&str]) -> serde_json::Value {
    serde_json::json!({
        "name": HOST_NAME,
        "description": "Hands the savi extension the desktop app's short-lived account token.",
        "path": exe_path,
        "type": "stdio",
        "allowed_origins": extension_ids
            .iter()
            .map(|id| format!("chrome-extension://{id}/"))
            .collect::<Vec<_>>(),
    })
}

/// Where each Chromium browser reads host manifests from, on macOS.
///
/// Returned for every supported browser whether or not it is installed —
/// writing into a directory that doesn't exist yet is harmless (we create it),
/// and it means installing a browser later still finds the host.
pub fn macos_manifest_paths(home: &std::path::Path) -> Vec<std::path::PathBuf> {
    let support = home.join("Library").join("Application Support");
    [
        "Google/Chrome",
        "Microsoft Edge",
        "BraveSoftware/Brave-Browser",
        "Chromium",
        "Arc/User Data",
    ]
    .iter()
    .map(|browser| {
        support
            .join(browser)
            .join("NativeMessagingHosts")
            .join(format!("{HOST_NAME}.json"))
    })
    .collect()
}

#[cfg(test)]
mod install_tests {
    use super::*;

    #[test]
    fn manifest_names_only_the_given_extensions() {
        let m = host_manifest("/opt/savi/savi-native-host", &["abc123"]);
        assert_eq!(m["name"], HOST_NAME);
        assert_eq!(m["type"], "stdio");
        assert_eq!(m["path"], "/opt/savi/savi-native-host");
        assert_eq!(m["allowed_origins"][0], "chrome-extension://abc123/");
        assert_eq!(m["allowed_origins"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn multiple_ids_are_all_allowed() {
        // Dev-loaded and store-published builds have different IDs; both need
        // to work without reinstalling the host.
        let m = host_manifest("/x", &["dev-id", "store-id"]);
        let origins = m["allowed_origins"].as_array().unwrap();
        assert_eq!(origins.len(), 2);
        assert!(origins.iter().any(|o| o == "chrome-extension://store-id/"));
    }

    #[test]
    fn covers_the_chromium_browsers_on_this_platform() {
        let paths = macos_manifest_paths(std::path::Path::new("/Users/x"));
        let joined: Vec<String> = paths.iter().map(|p| p.display().to_string()).collect();
        assert!(joined
            .iter()
            .any(|p| p.contains("Google/Chrome/NativeMessagingHosts")));
        assert!(joined
            .iter()
            .any(|p| p.contains("Microsoft Edge/NativeMessagingHosts")));
        // Every path is the manifest file itself, named for the host.
        assert!(joined.iter().all(|p| p.ends_with("dev.leoncao.savi.json")));
    }
}
