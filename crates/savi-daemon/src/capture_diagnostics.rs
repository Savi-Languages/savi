//! Local-only, bounded history outside the disposable capture/take folders.
//! No audio, subtitles, auth headers, or request bodies. Never sent to analytics.
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

const MAX_BYTES: u64 = 5 * 1024 * 1024;
static WRITER: Mutex<()> = Mutex::new(());

fn append(library: &Path, event: &Value, limit: u64) -> io::Result<()> {
    let _guard = WRITER.lock().unwrap_or_else(|e| e.into_inner());
    let dir = library.join(".diagnostics");
    fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    }
    let path = dir.join("capture.jsonl");
    let mut bytes = serde_json::to_vec(event)?;
    bytes.push(b'\n');
    if fs::metadata(&path).map(|m| m.len()).unwrap_or(0) + bytes.len() as u64 > limit {
        let previous = dir.join("capture.previous.jsonl");
        match fs::remove_file(&previous) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
        if path.exists() {
            fs::rename(&path, previous)?;
        }
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(&bytes)?;
    file.sync_data()
}

/// A paired operation. Missing terminal events after a process crash are visible;
/// ordinary unwinding records `abandoned` (not a fabricated success).
pub(crate) struct Attempt {
    library: PathBuf,
    id: String,
    episode: String,
    operation: &'static str,
    origin: &'static str,
    stage: &'static str,
    done: bool,
}
impl Attempt {
    pub(crate) fn new(
        library: &Path,
        episode: &str,
        operation: &'static str,
        origin: &'static str,
    ) -> Self {
        let this = Self {
            library: library.into(),
            id: uuid::Uuid::new_v4().to_string(),
            episode: episode.chars().take(512).collect(),
            operation,
            origin,
            stage: "start",
            done: false,
        };
        this.record("started", json!({}));
        this
    }
    pub(crate) fn stage(&mut self, stage: &'static str, facts: Value) {
        self.stage = stage;
        self.record("stage", facts);
    }
    pub(crate) fn finish<T, E: std::fmt::Display>(&mut self, result: &Result<T, E>, facts: Value) {
        self.done = true;
        match result {
            Ok(_) => self.record("succeeded", facts),
            Err(e) => {
                let message = e.to_string();
                // Keep the tool's bounded diagnostic tail; UTF-8 safe.
                let tail: String = message
                    .chars()
                    .rev()
                    .take(8000)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect();
                self.record("failed", json!({"error": tail}));
            }
        }
    }
    fn record(&self, outcome: &str, facts: Value) {
        let tools_dir = std::env::var_os(crate::proc::TOOLS_DIR_ENV).map(PathBuf::from);
        let event = json!({
            "schemaVersion": 1, "atMs": crate::episode_store::now_ms(),
            "attemptId": self.id, "episodeId": self.episode,
            "event": format!("{}_{}", self.operation, outcome), "origin": self.origin,
            "stage": self.stage, "pid": std::process::id(),
            "version": env!("CARGO_PKG_VERSION"), "gitSha": env!("SAVI_GIT_SHA"),
            "builtAt": env!("SAVI_BUILT_AT"),
            "ffmpeg": crate::proc::resolve("ffmpeg", tools_dir.as_deref()).to_string_lossy(),
            "facts": facts,
        });
        if let Err(e) = append(&self.library, &event, MAX_BYTES) {
            // Diagnostics must never turn a usable recording into a failed save.
            eprintln!("savi: unable to persist capture diagnostics: {e}");
        }
    }
}
impl Drop for Attempt {
    fn drop(&mut self) {
        if !self.done {
            self.record("abandoned", json!({}));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failure_survives_episode_cleanup_and_identifies_stage_and_build() {
        let dir = tempfile::tempdir().unwrap();
        let session = dir.path().join(".capture/test");
        fs::create_dir_all(&session).unwrap();
        let mut attempt = Attempt::new(dir.path(), "test", "finish", "capture_finish_request");
        attempt.stage("stitch_take", json!({"segments": 4}));
        attempt.finish(&Err::<(), _>("FFmpeg exit 234: bad timestamp"), json!({}));
        fs::remove_dir_all(session).unwrap();
        let raw = fs::read_to_string(dir.path().join(".diagnostics/capture.jsonl")).unwrap();
        let records: Vec<Value> = raw
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(records.len(), 3);
        assert_eq!(records[0]["attemptId"], records[2]["attemptId"]);
        assert_eq!(records[2]["event"], "finish_failed");
        assert_eq!(records[2]["stage"], "stitch_take");
        assert!(records[2]["facts"]["error"]
            .as_str()
            .unwrap()
            .contains("234"));
        assert_eq!(records[2]["gitSha"], env!("SAVI_GIT_SHA"));
    }
    #[test]
    fn rotating_and_concurrent_writes_remain_parseable() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), &json!({"old": true}), 20).unwrap();
        append(dir.path(), &json!({"new": true}), 20).unwrap();
        assert!(
            fs::read_to_string(dir.path().join(".diagnostics/capture.previous.jsonl"))
                .unwrap()
                .contains("old")
        );
        std::thread::scope(|scope| {
            for n in 0..12 {
                let dir = dir.path();
                scope.spawn(move || append(dir, &json!({"n":n}), MAX_BYTES).unwrap());
            }
        });
        let raw = fs::read_to_string(dir.path().join(".diagnostics/capture.jsonl")).unwrap();
        assert_eq!(raw.lines().count(), 13);
        for line in raw.lines() {
            serde_json::from_str::<Value>(line).unwrap();
        }
    }
    #[test]
    fn unwinding_is_not_reported_as_success_and_unwritable_log_is_nonfatal() {
        let dir = tempfile::tempdir().unwrap();
        {
            let _unfinished = Attempt::new(dir.path(), "test", "rebuild", "sync_import");
        }
        let raw = fs::read_to_string(dir.path().join(".diagnostics/capture.jsonl")).unwrap();
        assert!(raw.contains("rebuild_abandoned"));
        let bad = dir.path().join("not-a-directory");
        fs::write(&bad, "fixture").unwrap();
        let mut attempt = Attempt::new(&bad, "test", "rebuild", "sync_import");
        attempt.finish(&Ok::<(), io::Error>(()), json!({}));
    }
}
