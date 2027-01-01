use crate::ambient_model::{AmbientModel, Snapshot};
use std::io;
use std::sync::Arc;
use std::time::Duration;

const URL: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin";

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Action {
    Status,
    Install,
    Cancel,
    Remove,
}

// The model is public. Never send account credentials, library data, audio
// or a caller-supplied URL. A stalled connection must release the worker.
fn fetch() -> io::Result<impl io::Read> {
    let response = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(15))
        .timeout_write(Duration::from_secs(15))
        .build()
        .get(URL)
        .call()
        .map_err(io::Error::other)?;
    if response.status() != 200 {
        return Err(io::Error::other("Unexpected model response"));
    }
    Ok(response.into_reader())
}

#[tauri::command]
pub(crate) async fn manage_speech_model(
    action: Action,
    model: tauri::State<'_, Arc<AmbientModel>>,
) -> Result<Snapshot, &'static str> {
    let model = Arc::clone(model.inner());
    // Reserve before scheduling a download so an immediate cancel is visible
    // even while the blocking worker is still waiting for a slot.
    match action {
        Action::Install => model.begin()?,
        Action::Cancel => model.cancel(),
        _ => {}
    }
    tauri::async_runtime::spawn_blocking(move || {
        match action {
            Action::Status | Action::Cancel => {}
            Action::Remove => model.remove()?,
            Action::Install => model.transfer(fetch)?,
        }
        Ok(model.snapshot())
    })
    .await
    .map_err(|_| "Model worker stopped")?
}

#[tauri::command]
pub(crate) async fn set_background_listening(
    daemon: tauri::State<'_, Arc<savi_daemon::AppState>>,
    model: tauri::State<'_, Arc<AmbientModel>>,
    enabled: bool,
    install_id: Option<String>,
) -> Result<(), &'static str> {
    let daemon = Arc::clone(daemon.inner());
    let model = Arc::clone(model.inner());
    tauri::async_runtime::spawn_blocking(move || {
        model.set_listening(
            enabled,
            install_id.as_deref(),
            |path| daemon.start_local_ambient(path),
            |on| daemon.tap_hub.set_ambient_enabled(on),
        )
    })
    .await
    .map_err(|_| "Listening worker stopped")?
}
