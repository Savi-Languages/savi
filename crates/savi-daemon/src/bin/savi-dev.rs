//! Dev daemon: run the savi server without the Tauri shell.
//!
//! ```sh
//! cargo run -p savi-daemon --bin savi-dev -- [library_dir] [port] [static_dir]
//! ```
//!
//! Defaults: library `~/savi-library` (created), port 4030, no static dir.
//! Prints the URL + token to paste into the player's settings drawer.
//! Plain HTTP — fine for same-machine/dev use; the iPhone PWA path needs
//! the TLS setup (scripts/operations/setup-tls.sh) and the Tauri shell.

use std::path::PathBuf;

use savi_daemon::{generate_token, serve, AppState, ServerConfig};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut args = std::env::args().skip(1);
    let library_dir = args
        .next()
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs_home().join("savi-library"));
    let port: u16 = args.next().and_then(|p| p.parse().ok()).unwrap_or(4030);
    let static_dir = args.next().map(PathBuf::from);

    std::fs::create_dir_all(&library_dir)?;
    let token_path = library_dir.join(".token");
    let token = match std::fs::read_to_string(&token_path) {
        Ok(t) if !t.trim().is_empty() => t.trim().to_string(),
        _ => {
            let t = generate_token();
            std::fs::write(&token_path, &t)?;
            t
        }
    };

    // AI proxy target (SV-16). Override with SAVI_CLOUD_URL to point at a local
    // cloud (e.g. http://localhost:8080) for a live end-to-end test.
    let cloud_url = std::env::var("SAVI_CLOUD_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "https://savi.tianxiaocao.com".into());
    let config = ServerConfig {
        library_dir: library_dir.clone(),
        db_path: library_dir.join("savi.db"),
        token: token.clone(),
        default_lang: "ja".into(),
        anki_url: "http://127.0.0.1:8765".into(),
        cloud_url: cloud_url.clone(),
        // Ambient exposure in the dev daemon: point SAVI_WHISPER_MODEL at a
        // GGML file (and build with --features whisper) to enable.
        whisper_model: std::env::var("SAVI_WHISPER_MODEL").ok().map(Into::into),
        ambient_langs: vec!["es".into(), "ja".into()],
    };
    let state = AppState::new(config)?;

    let addr: std::net::SocketAddr = ([127, 0, 0, 1], port).into();
    println!("savi dev daemon");
    println!("  library : {}", library_dir.display());
    println!(
        "  url     : http://localhost:{port}  (LAN: \
         http://<this-mac>.local:{port})"
    );
    println!("  token   : {token}");
    println!(
        "  cloud   : {cloud_url}  (AI proxy; set SAVI_CLOUD_URL to override)"
    );
    if let Some(dir) = &static_dir {
        println!("  player  : serving {}", dir.display());
    } else {
        println!(
            "  player  : not served (pass a static dir, e.g. \
             packages/player/dist)"
        );
    }
    println!(
        "  anki    : POST /v2/anki/import (Anki + AnkiConnect must be running)"
    );

    serve(state, addr, None, static_dir).await
}

fn dirs_home() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}
