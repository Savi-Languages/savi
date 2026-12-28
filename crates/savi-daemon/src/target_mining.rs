//! Heard-target collection. The caller checks eligibility with the cloud.
//! The daemon checks the verified owner and heard evidence locally.
use crate::{ApiError, AppState, OwnerJwt};
use axum::{extract::State, Extension, Json};
use base64::Engine;
use savi_core::{encounter::LearningAction, event::now_ms};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MineTargetBody {
    account: String,
    episode_id: String,
    tmdb: i64,
    line_start_ms: i64,
    occurred_at_ms: i64,
    lang: String,
    line_text: String,
    surface: String,
    lemma: String,
    #[serde(default)]
    reading: Option<String>,
    #[serde(default)]
    gloss: Option<String>,
    #[serde(default)]
    image_base64: Option<String>,
    #[serde(default)]
    export_to_anki: bool,
    eligible: Option<bool>,
    auto_mine_to_anki: Option<bool>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Artifact {
    source: String,
    episode_id: String,
    line_start_ms: i64,
    line_text: String,
    lemma: String,
    surface: String,
    reading: Option<String>,
    gloss: Option<String>,
    audio_file: Option<String>,
    image_file: Option<String>,
}
fn mine_id(body: &MineTargetBody) -> String {
    let key = serde_json::json!([
        "savi-target-v1",
        body.account,
        body.lang,
        body.episode_id,
        body.line_start_ms,
        body.lemma
    ])
    .to_string();
    uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_URL, key.as_bytes()).to_string()
}
fn error(message: impl ToString) -> ApiError {
    ApiError::internal(message.to_string())
}

pub async fn mine_target(
    State(state): State<Arc<AppState>>,
    Extension(OwnerJwt(jwt)): Extension<OwnerJwt>,
    Extension(owner): Extension<crate::EventOwner>,
    Json(mut body): Json<MineTargetBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if jwt.is_empty() {
        return Err(ApiError {
            status: axum::http::StatusCode::FORBIDDEN,
            message:
                "A verified owner account is required for automatic mining"
                    .into(),
            component: None,
            code: None,
        });
    }
    if body.account.trim().is_empty()
        || body.account != body.account.trim()
        || body.lang.len() > 16
        || crate::normalize_lang(&body.lang).is_empty()
        || body.account.len() > 128
        || body.episode_id.is_empty()
        || body.episode_id.len() > 256
        || body.tmdb <= 0
        || body.line_start_ms < 0
        || body.lemma.is_empty()
        || body.lemma.len() > 256
        || body.reading.as_ref().is_some_and(|s| s.len() > 1024)
        || body.gloss.as_ref().is_some_and(|s| s.len() > 4000)
        || body.surface.len() > 1024
        || body.line_text.len() > 16000
        || body
            .image_base64
            .as_ref()
            .is_some_and(|s| s.len() > 600_000)
    {
        return Err(ApiError::bad_request("Invalid target line"));
    }
    verify_mine_account(&state, &jwt, &body.account)?;
    if state.outbox.embedded() && owner.0.is_none() {
        return Err(ApiError::conflict("Waiting for daemon sign-in"));
    }
    body.lang = crate::normalize_lang(&body.lang);
    let analyzer = state.analyzer(&body.lang)?;
    let matched = analyzer
        .reportable_lemmas(&body.line_text)
        .into_iter()
        .any(|t| t.lemma == body.lemma && t.surface == body.surface);
    let source = format!("watch:{}:{}", body.episode_id, body.line_start_ms);
    let heard = state
        .store
        .lock()
        .unwrap()
        .target_heard(
            owner.0.as_deref(),
            &body.lang,
            &source,
            &body.surface,
            body.occurred_at_ms,
        )
        .map_err(error)?;
    if !matched || !heard {
        return Err(ApiError {
            status: axum::http::StatusCode::CONFLICT,
            message: "The matching heard-line event must be recorded first"
                .into(),
            component: None,
            code: None,
        });
    }
    tokio::task::spawn_blocking(move || {
        mine_blocking(state, &jwt, body, source, owner)
    })
    .await
    .map_err(error)?
    .map(Json)
}
fn verify_mine_account(
    state: &AppState,
    jwt: &str,
    account: &str,
) -> Result<(), ApiError> {
    if state.trust.verified_subject(jwt).ok().as_deref() != Some(account) {
        return Err(ApiError {
            status: axum::http::StatusCode::FORBIDDEN,
            message: "Account mismatch or sign-in changed".into(),
            component: None,
            code: None,
        });
    }
    Ok(())
}

fn mine_blocking(
    state: Arc<AppState>,
    jwt: &str,
    body: MineTargetBody,
    source: String,
    owner: crate::EventOwner,
) -> Result<serde_json::Value, ApiError> {
    // Serializes automatic exports too, including uncertain addNote
    // reconciliation. Capture never takes this lock; database locks are held
    // only around SQLite I/O.
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let _guard = LOCK.get_or_init(|| Mutex::new(())).lock().unwrap();
    verify_mine_account(&state, jwt, &body.account)?;
    let id = mine_id(&body);
    let prior = state
        .store
        .lock()
        .unwrap()
        .target_mine_get(&id, &body.account)
        .map_err(error)?;
    let decision = body.eligible.zip(body.auto_mine_to_anki);
    if prior.is_none() && decision.is_none() {
        return Err(ApiError::conflict(
            "Refresh eligibility via /v2/targets/check and retry",
        ));
    }
    if prior.is_none() && body.eligible == Some(false) {
        return Ok(
            serde_json::json!({"ok":true,"skipped":"known-or-suppressed"}),
        );
    }
    let (artifact, note_id, created) = if let Some((payload, note)) = prior {
        (
            serde_json::from_str::<Artifact>(&payload).map_err(error)?,
            note,
            false,
        )
    } else {
        let artifact = prepare_artifact(&state, &body, &id, source.clone());
        let mut action =
            LearningAction::mined(&body.lang, &body.lemma, Some(source));
        action.id = id.clone();
        // Original heard time, not retry time: a later MarkedKnown must still
        // win.
        action.occurred_at_ms = body.occurred_at_ms;
        action.created_at_ms = now_ms();
        state
            .store
            .lock()
            .unwrap()
            .target_mine_save(
                owner.0.as_deref(),
                &body.account,
                &action,
                &serde_json::to_string(&artifact).map_err(error)?,
            )
            .map_err(error)?;
        (artifact, None, true)
    };
    let mut note = note_id;
    let mut pending =
        note.is_none() && body.export_to_anki && decision.is_none();
    if note.is_none() && body.export_to_anki && decision == Some((true, true)) {
        match export(&state, &artifact, &id) {
            Ok(note_id) => {
                state
                    .store
                    .lock()
                    .unwrap()
                    .target_mine_exported(&id, &body.account, note_id)
                    .map_err(error)?;
                note = Some(note_id);
            }
            Err(_) => {
                pending = true;
            } // Own review was saved; only export remains retryable.
        }
    }
    Ok(serde_json::json!({"ok":true,
            "created":created,
            "noteId":note,
            "ankiPending":pending,
            "hadAudio":artifact.audio_file.is_some(),
            "hadImage":artifact.image_file.is_some()}))
}
fn prepare_artifact(
    state: &AppState,
    body: &MineTargetBody,
    id: &str,
    source: String,
) -> Artifact {
    let dir = state.config.library_dir.join(".target-mine");
    let ready = std::fs::create_dir_all(&dir).is_ok();
    let audio = format!("savi_target_{id}.m4a");
    let out = dir.join(&audio);
    let resolved =
        crate::resolve_library_id(&state.config.library_dir, &body.episode_id);
    let mut audio_ok = false;
    if ready {
        if let Ok(sidecar) = state.load_sidecar(&resolved) {
            if let Some(line) = sidecar.lines.iter().find(|l| {
                l.source_start_ms == body.line_start_ms
                    && crate::normalize_ws(&l.text)
                        == crate::normalize_ws(&body.line_text)
            }) {
                if state.audio_path(&resolved).exists() {
                    let plan = [crate::recap::ReelSegment::Clip {
                        start_ms: line.start_ms,
                        end_ms: line.end_ms,
                    }];
                    audio_ok = crate::recap::build_reel(
                        &state.audio_path(&resolved),
                        &plan,
                        &out,
                    )
                    .is_ok();
                }
            }
        }
        if !audio_ok {
            audio_ok = crate::capture::clip_line_from_live_capture_at(
                &state.config.library_dir,
                &crate::capture::safe(&body.episode_id),
                &body.line_text,
                Some(body.line_start_ms),
                &out,
            )
            .is_ok();
        }
    }
    let image = format!("savi_target_{id}.jpg");
    let image_ok = ready
        && body
            .image_base64
            .as_ref()
            .and_then(|b| {
                base64::engine::general_purpose::STANDARD.decode(b).ok()
            })
            .filter(|bytes| {
                bytes.starts_with(&[0xff, 0xd8]) && bytes.len() <= 450_000
            })
            .is_some_and(|bytes| {
                std::fs::write(dir.join(&image), bytes).is_ok()
            });
    Artifact {
        source,
        episode_id: body.episode_id.clone(),
        line_start_ms: body.line_start_ms,
        line_text: body.line_text.clone(),
        lemma: body.lemma.clone(),
        surface: body.surface.clone(),
        reading: body.reading.clone(),
        gloss: body.gloss.clone(),
        audio_file: audio_ok.then_some(audio),
        image_file: image_ok.then_some(image),
    }
}
fn html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
fn export(
    state: &AppState,
    artifact: &Artifact,
    id: &str,
) -> Result<i64, String> {
    let url = &state.config.anki_url;
    let tag = format!("savi_target_{}", id.replace('-', ""));
    if let Some(note) = crate::anki_client::find_target_note(url, &tag)? {
        return Ok(note);
    }
    for file in [&artifact.audio_file, &artifact.image_file]
        .into_iter()
        .flatten()
    {
        let path = state.config.library_dir.join(".target-mine").join(file);
        crate::anki_client::store_media_file(
            url,
            file,
            &path.to_string_lossy(),
        )?;
    }
    let mut front = format!(
        "<div class=word>{}</div><div class=sentence>{}</div>\
         <span style=\"display:none\" aria-hidden=\"true\">{tag}</span>",
        html(&artifact.lemma),
        html(&artifact.line_text)
    );
    if let Some(audio) = &artifact.audio_file {
        front.push_str(&format!("[sound:{audio}]"));
    }
    let mut back = format!(
        "<div>{}</div><div>{}</div>",
        html(artifact.reading.as_deref().unwrap_or("")),
        html(artifact.gloss.as_deref().unwrap_or(""))
    );
    if let Some(image) = &artifact.image_file {
        back.push_str(&format!("<img src=\"{image}\">"));
    }
    crate::anki_client::create_deck(url, "savi")?;
    crate::anki_client::ensure_savi_model(url)?;
    // Stable first field + Anki duplicate prevention protects an uncertain
    // retry even when addNote completed after the findNotes reconciliation
    // request.
    match crate::anki_client::add_note(
        url,
        "savi",
        &front,
        &back,
        &["savi".into(), tag.clone()],
        false,
    ) {
        Ok(note) => Ok(note),
        Err(error) => {
            crate::anki_client::find_target_note(url, &tag)?.ok_or(error)
        }
    }
}
