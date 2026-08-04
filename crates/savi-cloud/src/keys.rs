//! `/v2/api-keys` — the user's own third-party API keys (SV-30).
//!
//! Not to be confused with hard constraint #4's keys: those are SAVI'S
//! provider credentials (LLM/DeepL/TMDB), env-only, never leaving the server.
//! These rows are keys the USER holds with third-party services —
//! OpenSubtitles today — entered in Savi settings and roamed to the user's
//! own clients, exactly as the old `openSubtitlesApiKey` roaming setting did.
//! GET therefore returns the raw key: the extension's subtitle fallback
//! consumes it client-side. Multiple keys per provider exist for quota
//! rotation (the subtitle fetch path skips keys marked exhausted).

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};

use savi_core::event::now_ms;

use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::store::ApiKeyRow;
use crate::AppState;

/// Providers a key may be stored for. A new integration is one entry here —
/// the table is provider-agnostic.
pub const PROVIDERS: &[&str] = &["opensubtitles"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyDto {
    pub id: String,
    pub provider: String,
    /// The raw key, verbatim — the owner's own credential (see module doc).
    pub key: String,
    pub label: Option<String>,
    /// 0 = usable; otherwise skip until this UTC instant (quota reset).
    pub exhausted_until_ms: i64,
    pub created_at_ms: i64,
}

impl From<ApiKeyRow> for ApiKeyDto {
    fn from(row: ApiKeyRow) -> Self {
        Self {
            id: row.id,
            provider: row.provider,
            key: row.key_value,
            label: row.label,
            exhausted_until_ms: row.exhausted_until_ms,
            created_at_ms: row.created_at_ms,
        }
    }
}

#[derive(Deserialize)]
pub struct KeysQuery {
    provider: Option<String>,
}

/// `GET /v2/api-keys[?provider=]` — the user's keys, oldest first (rotation
/// order).
pub async fn get_api_keys(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(query): Query<KeysQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let rows = state.store.api_keys(&user, query.provider.as_deref()).await?;
    let keys: Vec<ApiKeyDto> = rows.into_iter().map(ApiKeyDto::from).collect();
    Ok(Json(serde_json::json!({ "keys": keys })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddKeyBody {
    provider: String,
    key: String,
    #[serde(default)]
    label: Option<String>,
}

/// `POST /v2/api-keys` — store one key; answers the created row.
pub async fn post_api_key(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<AddKeyBody>,
) -> ApiResult<Json<ApiKeyDto>> {
    if !PROVIDERS.contains(&body.provider.as_str()) {
        return Err(ApiError::bad_request(format!(
            "unknown provider {:?} — expected one of {PROVIDERS:?}",
            body.provider
        )));
    }
    let key = body.key.trim();
    if key.is_empty() || key.len() > 200 {
        return Err(ApiError::bad_request("key must be 1–200 characters"));
    }
    let label = body.label.as_deref().map(str::trim).filter(|l| !l.is_empty());
    if label.is_some_and(|l| l.len() > 64) {
        return Err(ApiError::bad_request("label too long (64 max)"));
    }
    let row = ApiKeyRow {
        id: uuid::Uuid::new_v4().to_string(),
        provider: body.provider.clone(),
        key_value: key.to_string(),
        label: label.map(str::to_string),
        exhausted_until_ms: 0,
        created_at_ms: now_ms(),
    };
    state.store.api_key_put(&user, row.clone()).await?;
    Ok(Json(ApiKeyDto::from(row)))
}

/// `DELETE /v2/api-keys/{id}` — remove one key. 404 for an unknown or
/// foreign id (indistinguishable on purpose).
pub async fn delete_api_key(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if state.store.api_key_delete(&user, &id).await? {
        Ok(Json(serde_json::json!({ "ok": true })))
    } else {
        Err(ApiError::new(StatusCode::NOT_FOUND, "no such key"))
    }
}
