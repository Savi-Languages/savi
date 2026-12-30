use std::sync::Arc;

use crate::AppState;
#[cfg(feature = "whisper")]
use crate::{ambient, transcribe};

/// How often to re-check for a model that isn't there yet. The shell may be
/// downloading it right now; a stat call every 15s costs nothing and the task
/// ends the moment it lands.
const MODEL_POLL_EVERY: std::time::Duration =
    std::time::Duration::from_secs(15);

/// Boot the ambient exposure pipeline when everything it needs exists: the
/// `whisper` feature, a readable model file, and a platform with taps. Any
/// missing piece disables it with one log line — capture recording is
/// unaffected either way. The always-on hub also means the system-audio TCC
/// prompt fires here, at daemon start, rather than at first capture.
///
/// A CONFIGURED-but-absent model is not a failure: the desktop shell fetches
/// it in the background on first run, so this waits rather than deciding
/// "off" forever at boot. The shell renames the finished file into place
/// atomically, so seeing the path at all means the download completed.
pub(super) fn start_ambient_if_configured(state: &Arc<AppState>) {
    // Platforms with a real `tap` adapter. Elsewhere the hub is inert (its
    // enumerator returns nothing), so starting the pipeline would spin a
    // thread forever over an empty stream.
    if !cfg!(any(target_os = "macos", target_os = "windows")) {
        return;
    }
    let Some(model) = state.config.whisper_model.clone() else {
        eprintln!("savi: ambient exposure off (no whisper model configured)");
        return;
    };

    if model.exists() {
        start_ambient_with_model(state, &model);
        return;
    }

    eprintln!(
        "savi: ambient exposure waiting for a model at {}",
        model.display()
    );
    let state = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(MODEL_POLL_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if model.exists() {
                start_ambient_with_model(&state, &model);
                return;
            }
        }
    });
}

/// Start the pipeline against a model that is present on disk.
fn start_ambient_with_model(state: &Arc<AppState>, model: &std::path::Path) {
    #[cfg(feature = "whisper")]
    {
        let transcriber = match transcribe::WhisperTranscriber::new(model) {
            Ok(t) => Arc::new(t) as Arc<dyn transcribe::Transcriber>,
            Err(e) => {
                eprintln!("savi: ambient exposure off ({e})");
                return;
            }
        };
        let events = state.tap_hub.start_ambient();
        // Leaked deliberately: the pipeline lives for the daemon's lifetime.
        std::mem::forget(ambient::start_ambient_engine(
            state.clone(),
            transcriber,
            events,
        ));
        eprintln!("savi: ambient exposure ON (model {})", model.display());
    }
    #[cfg(not(feature = "whisper"))]
    {
        let _ = (state, model);
        eprintln!(
            "savi: ambient exposure off (built without the whisper feature)"
        );
    }
}
