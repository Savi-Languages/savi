//! Local reading processing. No cloud credentials are ever written to disk.

mod alignment;
mod anki_export;

use alignment::cleanup_job_inputs;
pub use alignment::{align, alignment_status, AlignBody};
pub use anki_export::{anki, AnkiBody};
use anki_export::{card_id, html};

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

#[cfg(test)]
mod tests;
