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
    /// An explicit local file always wins. Ignore the legacy automatic
    /// download flag, which was set on first run without user consent.
    #[serde(default)]
    pub(super) whisper_model: Option<PathBuf>,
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
        };
        std::fs::write(&path, serde_json::to_string_pretty(&settings)?)?;
        Ok(settings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_start_does_not_authorize_a_model_request() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            DaemonSettings::load_or_create(home.path(), home.path()).unwrap();
        let saved = serde_json::to_value(cfg).unwrap();
        assert!(saved.get("auto_download_model").is_none());
    }

    #[test]
    fn old_defaults_are_not_consent_and_custom_paths_survive() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            DaemonSettings::load_or_create(home.path(), home.path()).unwrap();
        let mut saved = serde_json::to_value(cfg).unwrap();
        saved["whisper_model"] = "local.bin".into();
        for old in [true, false] {
            saved["auto_download_model"] = old.into();
            let cfg: DaemonSettings =
                serde_json::from_value(saved.clone()).unwrap();
            assert_eq!(cfg.whisper_model, Some(PathBuf::from("local.bin")));
            let now = serde_json::to_value(cfg).unwrap();
            assert!(now.get("auto_download_model").is_none());
        }
    }
}
