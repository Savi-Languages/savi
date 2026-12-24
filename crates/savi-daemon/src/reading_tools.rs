//! Local reading processing. No cloud credentials are ever written to disk.
use crate::{ApiError, AppState, OwnerJwt};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Extension, Json,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path as FsPath, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};
fn io(error: impl ToString) -> ApiError {
    ApiError::internal(error.to_string())
}
fn owner(identity: Option<Extension<OwnerJwt>>) -> Result<String, ApiError> {
    let jwt = identity
        .map(|Extension(OwnerJwt(jwt))| jwt)
        .filter(|jwt| !jwt.is_empty())
        .ok_or_else(|| ApiError {
            status: StatusCode::FORBIDDEN,
            message: "Sign in to use local reading tools".into(),
            component: None,
            code: None,
        })?;
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(jwt.split('.').nth(1).unwrap_or(""))
        .map_err(|_| ApiError {
            status: StatusCode::FORBIDDEN,
            message:
                "Sign in to your Savi account before using local reading tools"
                    .into(),
            component: None,
            code: None,
        })?;
    let value: Value = serde_json::from_slice(&raw).map_err(io)?;
    let sub = value["sub"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::bad_request("Missing owner"))?;
    Ok(
        uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, sub.as_bytes())
            .to_string(),
    )
}
fn root(s: &AppState) -> PathBuf {
    s.config.library_dir.join(".reading-tools")
}
fn python(s: &AppState) -> PathBuf {
    std::env::var_os("SAVI_READING_PYTHON")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            root(s).join("venv").join(if cfg!(windows) {
                "Scripts/python.exe"
            } else {
                "bin/python"
            })
        })
}
fn write(path: &FsPath, bytes: &[u8]) -> Result<(), ApiError> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).truncate(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
        .and_then(|mut f| f.write_all(bytes))
        .map_err(io)
}
fn directory(path: &FsPath) -> Result<(), ApiError> {
    std::fs::create_dir_all(path).map_err(io)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
            .map_err(io)?;
    }
    Ok(())
}
pub async fn capabilities(
    State(s): State<Arc<AppState>>,
    identity: Option<Extension<OwnerJwt>>,
) -> Result<Json<Value>, ApiError> {
    owner(identity)?;
    Ok(Json(json!({
        "alignment": python(&s).is_file()
            && crate::proc::alignment_worker(python(&s)).is_some(),
        "anki": true,
        "maxAudioBytes": 67108864,
    })))
}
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
    fn validate(&self) -> Result<(), ApiError> {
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
fn cleanup_job_inputs(dir: &FsPath) {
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
        include_bytes!("../../../scripts/reading/align.py"),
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
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnkiBody {
    pub episode_id: String,
    pub line_text: String,
    pub term: String,
    pub reading: Option<String>,
    pub deck: String,
    pub card_type: String,
    pub audio_base64: Option<String>,
}
impl AnkiBody {
    fn validate(&self) -> Result<(), ApiError> {
        if !self.episode_id.starts_with("reading:")
            || self.episode_id.len() > 150
            || self.line_text.trim().is_empty()
            || self.line_text.len() > 12000
            || self.term.trim().is_empty()
            || self.term.len() > 500
            || self.reading.as_ref().is_some_and(|s| s.len() > 1024)
            || self.deck.trim().is_empty()
            || self.deck.len() > 200
            || self.deck.chars().any(char::is_control)
            || !matches!(self.card_type.as_str(), "word" | "sentence")
            || self
                .audio_base64
                .as_ref()
                .is_some_and(|s| s.len() > 12_000_000)
        {
            return Err(ApiError::bad_request("Invalid reading card"));
        }
        Ok(())
    }
}
fn html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
fn card_id(account: &str, b: &AnkiBody) -> String {
    uuid::Uuid::new_v5(
        &uuid::Uuid::NAMESPACE_OID,
        &serde_json::to_vec(&(
            account,
            &b.episode_id,
            &b.line_text,
            &b.term,
            &b.card_type,
            b.deck.trim(),
        ))
        .unwrap(),
    )
    .to_string()
    .replace('-', "")
}
pub async fn anki(
    State(s): State<Arc<AppState>>,
    identity: Option<Extension<OwnerJwt>>,
    Json(body): Json<AnkiBody>,
) -> Result<Json<Value>, ApiError> {
    let account = owner(identity)?;
    body.validate()?;
    let audio = body
        .audio_base64
        .as_ref()
        .map(|b| base64::engine::general_purpose::STANDARD.decode(b))
        .transpose()
        .map_err(|_| ApiError::bad_request("Invalid audio encoding"))?;
    if audio.as_ref().is_some_and(|b| {
        b.len() < 44
            || !b.starts_with(b"RIFF")
            || &b[8..12] != b"WAVE"
            || b.len() > 8_000_000
    }) {
        return Err(ApiError::bad_request(
            "Audio clip must be WAV and smaller than 8 MB",
        ));
    }
    tokio::task::spawn_blocking(move || {
        export(&s, &account, &body, audio.as_deref())
    })
    .await
    .map_err(io)?
    .map(Json)
}
fn export(
    s: &AppState,
    account: &str,
    b: &AnkiBody,
    audio: Option<&[u8]>,
) -> Result<Value, ApiError> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let _guard = LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let id = card_id(account, b);
    let tag = format!("savi_reading_{id}");
    let url = &s.config.anki_url;
    if let Some(note) =
        crate::anki_client::find_target_note(url, &tag).map_err(io)?
    {
        return Ok(json!({
            "noteId": note,
            "alreadyExported": true,
            "hadAudio": audio.is_some(),
        }));
    }
    let filename = format!("savi_reading_{id}.wav");
    if let Some(bytes) = audio {
        crate::anki_client::store_media_file_data(
            url,
            &filename,
            &base64::engine::general_purpose::STANDARD.encode(bytes),
        )
        .map_err(io)?;
    }
    let entries: Vec<savi_study::card::CardEntry> =
        savi_study::dict::lookup(&b.term)
            .into_iter()
            .map(|e| savi_study::card::CardEntry {
                kanji: e.kanji,
                readings: e.readings,
                senses: e
                    .senses
                    .into_iter()
                    .map(|s| savi_study::card::CardSense {
                        pos: s.pos,
                        glosses: s.glosses,
                    })
                    .collect(),
            })
            .collect();
    let kanji: Vec<savi_study::card::CardKanji> =
        savi_study::kanji::breakdown(&b.term)
            .into_iter()
            .map(|k| savi_study::card::CardKanji {
                ch: k.kanji.chars().next().unwrap_or(' '),
                keyword: k.keyword,
                on: k.on,
                kun: k.kun,
                meanings: k.meanings,
                components: k.components,
                story: None,
                community_story: k.community_story,
                examples: savi_study::dict::words_with_kanji(
                    k.kanji.chars().next().unwrap_or(' '),
                    4,
                )
                .into_iter()
                .map(|e| savi_study::card::CardKanjiExample {
                    word: e.word,
                    reading: e.reading,
                })
                .collect(),
            })
            .collect();
    let furigana = s
        .analyzer("ja")
        .ok()
        .map(|a| {
            savi_study::annotate::annotate_line(a.as_ref(), &b.line_text)
                .into_iter()
                .map(|t| savi_study::card::CardFuriganaToken {
                    is_target: t.lemma.as_deref() == Some(&b.term),
                    text: t.text,
                    reading: t.reading,
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let card = savi_study::card::build_card(&savi_study::card::CardInput {
        term: &b.term,
        surface: Some(&b.term),
        reading: b.reading.as_deref(),
        sentence: &b.line_text,
        entries: &entries,
        kanji: &kanji,
        furigana: &furigana,
        enrichment: None,
        image_filename: None,
        audio_filename: audio.map(|_| filename.as_str()),
    });
    let front = format!(
        "{}<span style=\"display:none\">{tag}</span>",
        if b.card_type == "word" {
            format!("<div class=word>{}</div>", html(&b.term))
        } else {
            card.front
        }
    );
    crate::anki_client::create_deck(url, &b.deck).map_err(io)?;
    crate::anki_client::ensure_savi_model(url).map_err(io)?;
    let note = match crate::anki_client::add_note(
        url,
        &b.deck,
        &front,
        &card.back,
        &["savi".into(), tag.clone()],
        false,
    ) {
        Ok(note) => note,
        Err(e) => crate::anki_client::find_target_note(url, &tag)
            .map_err(io)?
            .ok_or_else(|| io(e))?,
    };
    Ok(json!({
        "noteId": note,
        "hadAudio": audio.is_some(),
        "alreadyExported": false,
    }))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn alignment_limits() {
        let mut b = AlignBody {
            id: uuid::Uuid::new_v4().to_string(),
            lang: "ja".into(),
            model: "small".into(),
            sentences: vec!["猫。".into()],
            audio_base64: "".into(),
        };
        assert!(b.validate().is_ok());
        b.model = "../../escape".into();
        assert!(b.validate().is_err());
    }
    #[test]
    fn completed_alignment_removes_private_inputs_but_keeps_resume_results() {
        let temp = tempfile::tempdir().unwrap();
        for name in ["audio", "request.json", "worker.py", "worker.log"] {
            std::fs::write(temp.path().join(name), b"private").unwrap();
        }
        std::fs::write(temp.path().join("status.json"), br#"{"state":"done"}"#)
            .unwrap();
        std::fs::write(temp.path().join("result.json"), br#"{"sentences":[]}"#)
            .unwrap();
        cleanup_job_inputs(temp.path());
        for name in ["audio", "request.json", "worker.py", "worker.log"] {
            assert!(!temp.path().join(name).exists());
        }
        assert!(temp.path().join("status.json").is_file());
        assert!(temp.path().join("result.json").is_file());
    }
    #[test]
    fn anki_identity_and_escaping() {
        let b = AnkiBody {
            episode_id: format!("reading:{}:0", uuid::Uuid::new_v4()),
            line_text: "猫。".into(),
            term: "猫".into(),
            reading: None,
            deck: "savi".into(),
            card_type: "word".into(),
            audio_base64: None,
        };
        assert!(b.validate().is_ok());
        assert_eq!(card_id("a", &b), card_id("a", &b));
        assert_ne!(card_id("a", &b), card_id("b", &b));
        assert_eq!(html("<script>"), "&lt;script&gt;");
        let mut other = b.clone();
        other.deck = "Other".into();
        assert_ne!(card_id("a", &b), card_id("a", &other));
    }
}
