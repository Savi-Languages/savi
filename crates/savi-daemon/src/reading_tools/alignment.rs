use super::*;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignBody {
    pub id: String,
    pub lang: String,
    pub model: String,
    pub sentences: Vec<String>,
    #[serde(skip_serializing)]
    pub audio_base64: String,
}

impl AlignBody {
    pub(super) fn validate(&self) -> Result<(), ApiError> {
        if uuid::Uuid::parse_str(&self.id).is_err()
            || !matches!(self.lang.as_str(), "ja" | "en" | "es" | "fr" | "de")
            || !matches!(
                self.model.as_str(),
                "tiny" | "base" | "small" | "medium" | "turbo"
            )
            || self.sentences.is_empty()
            || self.sentences.len() > 50000
            || self
                .sentences
                .iter()
                .any(|s| s.trim().is_empty() || s.len() > 16000)
            || self.sentences.iter().map(|s| s.len()).sum::<usize>() > 4_000_000
            || self.audio_base64.len() > 90_000_000
        {
            return Err(ApiError::bad_request(
                "Invalid alignment request or files too large",
            ));
        }
        Ok(())
    }
}

fn job(s: &AppState, owner: &str, id: &str) -> Result<PathBuf, ApiError> {
    if uuid::Uuid::parse_str(id).is_err() {
        return Err(ApiError::bad_request("Invalid job ID"));
    }
    Ok(root(s).join("jobs").join(owner).join(id))
}

const JOB_RETENTION_SECS: u64 = 30 * 24 * 60 * 60;

pub(super) fn cleanup_job_inputs(dir: &FsPath) {
    for name in ["audio", "request.json", "worker.py", "worker.log"] {
        let _ = std::fs::remove_file(dir.join(name));
    }
}

fn prune_old_jobs(jobs: &FsPath) {
    for account in std::fs::read_dir(jobs).into_iter().flatten().flatten() {
        for entry in std::fs::read_dir(account.path())
            .into_iter()
            .flatten()
            .flatten()
        {
            let expired = std::fs::metadata(entry.path().join("status.json"))
                .and_then(|m| m.modified())
                .ok()
                .and_then(|time| time.elapsed().ok())
                .is_some_and(|age| age.as_secs() > JOB_RETENTION_SECS);
            if expired {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
        let _ = std::fs::remove_dir(account.path());
    }
}

fn status(dir: &FsPath) -> Result<Value, ApiError> {
    let bytes =
        std::fs::read(dir.join("status.json")).map_err(|_| ApiError {
            status: StatusCode::NOT_FOUND,
            message: "Alignment job not found".into(),
            component: None,
            code: None,
        })?;
    let mut value: Value = serde_json::from_slice(&bytes).map_err(io)?;
    if value["state"] == "running"
        && std::fs::metadata(dir.join("status.json"))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|elapsed| elapsed.as_secs() > 4 * 3600)
    {
        value = json!({
            "state": "failed",
            "message": "Alignment has not reported progress in four hours. \
                        Check the local runtime and retry.",
        });
        let _ = write(
            &dir.join("status.json"),
            b"{\"state\":\"failed\",\"message\":\"Alignment has not reported \
              progress in four hours. Check the local runtime and retry.\"}",
        );
        cleanup_job_inputs(dir);
    }
    if value["state"] == "done" {
        value["result"] = serde_json::from_slice(
            &std::fs::read(dir.join("result.json")).map_err(io)?,
        )
        .map_err(io)?;
    }
    Ok(value)
}

pub async fn alignment_status(
    State(s): State<Arc<AppState>>,
    identity: Option<Extension<OwnerJwt>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(status(&job(&s, &owner(identity)?, &id)?)?))
}

pub async fn align(
    State(s): State<Arc<AppState>>,
    identity: Option<Extension<OwnerJwt>>,
    Json(body): Json<AlignBody>,
) -> Result<Json<Value>, ApiError> {
    let account = owner(identity)?;
    tokio::task::spawn_blocking(move || start_alignment(&s, &account, body))
        .await
        .map_err(io)?
}

fn start_alignment(
    s: &AppState,
    account: &str,
    body: AlignBody,
) -> Result<Json<Value>, ApiError> {
    body.validate()?;
    static START: OnceLock<Mutex<()>> = OnceLock::new();
    let _start = START
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    prune_old_jobs(&root(s).join("jobs"));
    let dir = job(&s, &account, &body.id)?;
    if dir.join("status.json").is_file() {
        return Ok(Json(status(&dir)?));
    }
    if !python(&s).is_file() {
        return Err(ApiError::bad_request(
            "Local alignment needs the optional reading runtime. Run \
             scripts/reading/setup.sh once on this Mac, or import text without \
             alignment.",
        ));
    }
    let mut worker =
        crate::proc::alignment_worker(python(&s)).ok_or_else(|| {
            ApiError::bad_request(
                "Local alignment needs ffmpeg. Restore the desktop tools or \
             install ffmpeg before retrying.",
            )
        })?;
    // One acoustic model at a time, including jobs surviving a webview restart.
    let jobs = root(&s).join("jobs");
    for account in std::fs::read_dir(&jobs).into_iter().flatten().flatten() {
        for entry in std::fs::read_dir(account.path())
            .into_iter()
            .flatten()
            .flatten()
        {
            if status(&entry.path())
                .ok()
                .is_some_and(|v| v["state"] == "running")
            {
                return Err(ApiError {
                    status: StatusCode::TOO_MANY_REQUESTS,
                    message:
                        "Another audiobook is still aligning on this computer. \
                              Resume it or wait for completion."
                            .into(),
                    component: None,
                    code: None,
                });
            }
        }
    }
    let audio = base64::engine::general_purpose::STANDARD
        .decode(&body.audio_base64)
        .map_err(|_| ApiError::bad_request("Invalid audio encoding"))?;
    if audio.is_empty() || audio.len() > 64 * 1024 * 1024 {
        return Err(ApiError::bad_request("Alignment audio must be 1–64 MB"));
    }
    directory(&root(&s))?;
    directory(&dir)?;
    write(&dir.join("audio"), &audio)?;
    write(
        &dir.join("request.json"),
        &serde_json::to_vec(&body).map_err(io)?,
    )?;
    write(
        &dir.join("worker.py"),
        include_bytes!("../../../../scripts/reading/align.py"),
    )?;
    write(
        &dir.join("status.json"),
        br#"{"state":"running","message":"Starting local acoustic alignment"}"#,
    )?;
    write(&dir.join("worker.log"), b"")?;
    let log = std::fs::OpenOptions::new()
        .write(true)
        .open(dir.join("worker.log"))
        .map_err(io)?;
    let child = worker
        .arg(dir.join("worker.py"))
        .arg("--job-dir")
        .arg(&dir)
        .stdin(std::process::Stdio::null())
        .stdout(log.try_clone().map_err(io)?)
        .stderr(log)
        .spawn();
    match child {
        Ok(mut child) => {
            let saved = dir.clone();
            tokio::task::spawn_blocking(move || {
                let exit = child.wait();
                if exit.as_ref().is_err() || exit.is_ok_and(|e| !e.success()) {
                    if status(&saved)
                        .ok()
                        .is_none_or(|v| v["state"] == "running")
                    {
                        let _ = write(
                            &saved.join("status.json"),
                            b"{\"state\":\"failed\",\"message\":\"Alignment \
                              worker \
                            stopped. \
                              Check the local reading runtime and retry.\"}",
                        );
                    }
                }
                cleanup_job_inputs(&saved);
            });
        }
        Err(_) => {
            write(
                &dir.join("status.json"),
                b"{\"state\":\"failed\",\"message\":\"Could not start the \
                local \
                  alignment runtime\"}",
            )?;
            cleanup_job_inputs(&dir);
        }
    }
    Ok(Json(status(&dir)?))
}
