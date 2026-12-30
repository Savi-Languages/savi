use std::path::PathBuf;

use serde::Deserialize;

/// Daemon configuration. The Tauri shell loads this from its config file;
/// tests construct it directly.
#[derive(Debug, Clone, Deserialize)]
pub struct ServerConfig {
    /// Directory holding `<id>.m4a` + `<id>.sidecar.json` pairs.
    pub library_dir: PathBuf,
    pub db_path: PathBuf,
    /// Shared bearer token. Required — there is no unauthenticated mode.
    pub token: String,
    /// Default language when a sidecar has none (e.g. "ja").
    #[serde(default = "default_lang")]
    pub default_lang: String,
    /// AnkiConnect endpoint.
    #[serde(default = "default_anki_url")]
    pub anki_url: String,
    /// The cloud AI proxy base URL (SV-16). Segment/explain/mine relay the
    /// caller's Supabase JWT here for LLM completions — the daemon holds no
    /// key. Defaults to the production domain; a dev build points it at a local
    /// cloud.
    #[serde(default = "default_cloud_url")]
    pub cloud_url: String,
    /// GGML whisper model for ambient transcription. None (or a missing file,
    /// or a build without the `whisper` feature) cleanly disables the ambient
    /// pipeline — capture recording is unaffected.
    #[serde(default)]
    pub whisper_model: Option<PathBuf>,
    /// The STARTING set of languages ambient capture may record, lowercase.
    ///
    /// Defaults to every language savi can analyze EXCEPT English. An analyzer
    /// exists for English so that English system audio counts as English word
    /// exposure — defensible in principle, but in practice it means every
    /// meeting, podcast and video near the machine gets transcribed into rows
    /// the language selector then hides. Neither builder is studying English,
    /// so the default excludes it.
    ///
    /// Deliberately NOT `[default_lang]`: that field is the fallback for
    /// untagged sidecars and can easily be stale (an install set up for
    /// Japanese while its owner studies Spanish), and silently dropping the
    /// language somebody IS learning would be far worse than keeping one they
    /// are not.
    ///
    /// Since 0.47.0 this is only the *seed*. The live set is
    /// [`crate::AppState::ambient_langs`], which the webview narrows to the
    /// language the user is actually studying via
    /// `POST /v2/config/ambient-langs` — the daemon holds no cloud credential
    /// and cannot read `targetLanguage` itself. Keeping this default
    /// permissive is what makes a missed push harmless.
    #[serde(default = "default_ambient_langs")]
    pub ambient_langs: Vec<String>,
}

pub(crate) fn default_ambient_langs() -> Vec<String> {
    vec!["es".into(), "ja".into(), "fr".into(), "de".into()]
}

/// The same default, for embedders building a `ServerConfig` by hand.
pub fn default_ambient_langs_public() -> Vec<String> {
    default_ambient_langs()
}

fn default_lang() -> String {
    "ja".into()
}

fn default_anki_url() -> String {
    "http://127.0.0.1:8765".into()
}

fn default_cloud_url() -> String {
    "https://savi.tianxiaocao.com".into()
}

/// Random shared token for first-run config.
pub fn generate_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
