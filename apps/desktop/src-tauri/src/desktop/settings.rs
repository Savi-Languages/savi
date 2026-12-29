use super::*;

/// Daemon settings persisted in the app config dir. First run generates a
/// token and sensible paths; users edit the JSON to add TLS cert paths
/// (scripts/operations/setup-tls.sh) or point at a player build.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub(super) struct DaemonSettings {
    pub(super) port: u16,
    pub(super) token: String,
    pub(super) library_dir: PathBuf,
    pub(super) db_path: PathBuf,
    pub(super) default_lang: String,
    pub(super) anki_url: String,
    /// The cloud AI proxy base URL (SV-16); the daemon relays the owner's JWT
    /// here for LLM completions. Defaulted so pre-existing daemon.json files
    /// load.
    #[serde(default = "default_cloud_url")]
    pub(super) cloud_url: String,
    pub(super) tls_cert: Option<PathBuf>,
    pub(super) tls_key: Option<PathBuf>,
    pub(super) static_dir: Option<PathBuf>,
    /// GGML whisper model for ambient exposure. Unset (the default) resolves
    /// to `<app-data>/models/ggml-small.bin`, which `auto_download_model`
    /// fetches on first run if it isn't there.
    #[serde(default)]
    pub(super) whisper_model: Option<PathBuf>,
    /// Fetch the speech model in the background when it's missing. On by
    /// default: ambient capture is a headline feature and a silent "off"
    /// because a file wasn't there is a bad first run. Set false to keep the
    /// ~466 MB off a metered connection and install it by hand.
    #[serde(default = "default_true")]
    pub(super) auto_download_model: bool,
}

fn default_true() -> bool {
    true
}

/// Where the model comes from, and the floor a plausible one clears.
///
/// `small` is the size/quality knee for this job: `base` mishears enough
/// Spanish to poison vocabulary data, `medium` triples the download and the
/// per-window latency for a transcript nobody reads directly.
const WHISPER_MODEL_URL: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin";

const WHISPER_MODEL_MIN_BYTES: u64 = 100 * 1024 * 1024;

/// Download the speech model in the background.
///
/// Deliberately the SHELL's job, not the daemon's. The daemon is built to make
/// no outbound requests at all (it doesn't even fetch JWKS — the webview
/// provisions those), and a 466 MB HTTP client is not the thing to put in it.
/// The shell already owns the app-data directory and already resolves this
/// path before handing it over, so the responsibility is where it was anyway.
pub(super) fn spawn_model_download(dest: PathBuf) {
    std::thread::spawn(move || match download_model(&dest) {
        Ok(bytes) => eprintln!(
            "savi: whisper model ready ({bytes} bytes) — \
             ambient capture will start shortly"
        ),
        Err(e) => eprintln!(
            "savi: whisper model download failed ({e}); ambient stays off. \
                 Drop a GGML model at {} to enable it.",
            dest.display()
        ),
    });
}

fn download_model(
    dest: &std::path::Path,
) -> Result<u64, Box<dyn std::error::Error>> {
    if dest.exists() {
        return Ok(0);
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // Write beside the target, then rename. The daemon polls for the FINAL
    // name, so an interrupted download is never visible under it — without
    // this, a half-written file would look like a valid model forever and
    // ambient would fail on every start with a confusing whisper error.
    let part = dest.with_extension("part");
    eprintln!(
        "savi: downloading whisper model (~466 MB, one time) → {}",
        dest.display()
    );

    let response = ureq::get(WHISPER_MODEL_URL).call()?;
    let expected: Option<u64> = response
        .header("content-length")
        .and_then(|v| v.parse::<u64>().ok());

    let mut reader = response.into_reader();
    let mut file = std::fs::File::create(&part)?;
    let written = std::io::copy(&mut reader, &mut file)?;
    file.sync_all()?;
    drop(file);

    let fail = |msg: String| -> Box<dyn std::error::Error> {
        let _ = std::fs::remove_file(&part);
        msg.into()
    };
    if let Some(expected) = expected {
        if written != expected {
            return Err(fail(format!(
                "truncated at {written} of {expected} bytes"
            )));
        }
    }
    // An HTML error page or a redirect stub would sail through the length
    // check by agreeing with its own (tiny) content-length.
    if written < WHISPER_MODEL_MIN_BYTES {
        return Err(fail(format!(
            "implausibly small ({written} bytes) — not a model"
        )));
    }

    std::fs::rename(&part, dest)?;
    Ok(written)
}

fn default_cloud_url() -> String {
    "https://savi.tianxiaocao.com".into()
}

impl DaemonSettings {
    pub(super) fn load_or_create(
        config_dir: &std::path::Path,
        data_dir: &std::path::Path,
    ) -> std::io::Result<Self> {
        std::fs::create_dir_all(config_dir)?;
        let path = config_dir.join("daemon.json");
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(settings) = serde_json::from_str(&raw) {
                return Ok(settings);
            }
        }
        let library_dir = data_dir.join("library");
        std::fs::create_dir_all(&library_dir)?;
        let settings = Self {
            port: 4030,
            token: savi_daemon::generate_token(),
            library_dir: library_dir.clone(),
            db_path: data_dir.join("savi.db"),
            default_lang: "ja".into(),
            anki_url: "http://127.0.0.1:8765".into(),
            cloud_url: default_cloud_url(),
            tls_cert: None,
            tls_key: None,
            static_dir: None,
            whisper_model: None,
            auto_download_model: true,
        };
        std::fs::write(&path, serde_json::to_string_pretty(&settings)?)?;
        Ok(settings)
    }
}
