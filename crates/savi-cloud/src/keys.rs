//! `/v2/api-keys` — the user's own third-party API keys (SV-30, widened SV-10).
//!
//! Not to be confused with hard constraint #4's keys: those are SAVI'S
//! provider credentials, env-only, never leaving the server. These rows are
//! keys the USER holds with third-party services, entered in Savi settings.
//!
//! ## Two classes of key, and why they are handled differently
//!
//! **OpenSubtitles** (SV-30) is stored plaintext and `GET` returns it RAW,
//! because the *client* is what spends it — the extension's subtitle fallback
//! calls OpenSubtitles directly. Roaming the key to the user's own clients is
//! the entire point, exactly as the old `openSubtitlesApiKey` setting did.
//! Multiple keys per provider exist for quota rotation (the subtitle fetch
//! path skips keys marked exhausted).
//!
//! **LLM providers** (SV-10's bring-your-own-key) are the opposite: the CLOUD
//! spends them — it runs the provider chain — so no client ever needs the
//! value. They are therefore sealed at rest (AES-256-GCM under
//! `SAVI_KEY_SEAL_SECRET`, AAD-bound to `user_id|provider|id` so a blob cannot
//! be relocated to another row) and `GET` returns only a masked hint. A key is
//! a billing credential; handing it back to a browser to display would widen
//! its blast radius for nothing.
//!
//! The two classes share one table and one set of routes — only value handling
//! differs, discriminated by the `sealed` column.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};

use savi_core::event::now_ms;

use crate::auth::AuthUser;
use crate::crypto::{self, TokenKey};
use crate::error::{ApiError, ApiResult};
use crate::savi_warn;
use crate::store::{ApiKeyRow, KeyCaps};
use crate::AppState;

/// Providers a key may be stored for. A new integration is one entry here —
/// the table is provider-agnostic.
/// How many keys one user may store for one provider, and in all.
///
/// Every stored LLM key is a hop in that user's chain, tried — and retried
/// on 429/5xx — on every call, `/v2/gloss` included, before savi's. With no
/// cap, a few hundred dead keys turned one gloss into a few hundred provider
/// round trips. Three per provider covers rotating a key and a spare; twelve
/// covers every provider at once.
pub const MAX_KEYS_PER_PROVIDER: usize = 3;
pub const MAX_KEYS_TOTAL: usize = 12;

pub const PROVIDERS: &[&str] = &[
    "opensubtitles",
    "openrouter",
    "gemini",
    "groq",
    "cerebras",
    "openai",
    "anthropic",
    "deepl",
];

/// The subset the CLOUD spends on the user's behalf, so the value is sealed at
/// rest and never returned. Everything here must also be in [`PROVIDERS`], and
/// every name must match `ai.rs`'s provider names — that string is the join
/// between a stored row and a chain entry.
pub const SEALED_PROVIDERS: &[&str] = &[
    "openrouter",
    "gemini",
    "groq",
    "cerebras",
    "openai",
    "anthropic",
    "deepl",
];

/// Whether this provider's keys are sealed at rest and masked on read.
pub fn is_sealed_provider(provider: &str) -> bool {
    SEALED_PROVIDERS.contains(&provider)
}

/// The LLM-key sealing secret, base64 of exactly 32 bytes.
///
/// Deliberately its own env var rather than reusing `DRIVE_TOKEN_KEY`:
/// rotating one credential class must not invalidate the other. Absent (or
/// malformed) → `None`, and storing an LLM key answers 501, the same
/// "not configured on this deployment" gate `AiState` and the Drive broker
/// use. Never a silent fall back to plaintext.
pub fn seal_key_from_env() -> Option<Arc<TokenKey>> {
    let raw = std::env::var("SAVI_KEY_SEAL_SECRET")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())?;
    match TokenKey::from_base64_named(&raw, "SAVI_KEY_SEAL_SECRET") {
        Ok(k) => Some(Arc::new(k)),
        Err(e) => {
            savi_warn!("keys: {e} — LLM provider keys cannot be stored");
            None
        }
    }
}

/// The associated data bound into every sealed row: identity, not secret.
///
/// Without it a sealed blob is self-contained and anyone with DB *write*
/// access could move it between rows — swapping their own key onto another
/// user, or a cheap provider's key onto an expensive one. With it, a relocated
/// blob fails its tag check instead of opening.
fn aad(user_id: &str, provider: &str, id: &str) -> Vec<u8> {
    format!("{user_id}|{provider}|{id}").into_bytes()
}

/// Seal a raw key for storage. The stored form is base64 (the column is TEXT).
pub fn seal_value(
    key: &TokenKey,
    user_id: &str,
    provider: &str,
    id: &str,
    raw: &str,
) -> String {
    B64.encode(crypto::seal_with_aad(
        key,
        raw.as_bytes(),
        &aad(user_id, provider, id),
    ))
}

/// Recover a raw key from a stored row. Fails on a wrong secret, a tampered
/// blob, or a blob that belongs to a different row.
pub fn open_value(
    key: &TokenKey,
    user_id: &str,
    row: &ApiKeyRow,
) -> anyhow::Result<String> {
    let blob = B64
        .decode(row.key_value.trim())
        .map_err(|_| anyhow::anyhow!("sealed key is not valid base64"))?;
    let plain = crypto::open_with_aad(
        key,
        &blob,
        &aad(user_id, &row.provider, &row.id),
    )?;
    Ok(String::from_utf8(plain)?)
}

/// What a sealed key looks like to the owner: enough to tell two keys apart,
/// not enough to spend. Short keys mask entirely rather than leaking a
/// proportionally large slice of themselves.
fn mask(raw: &str) -> String {
    let tail: String = raw
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    if raw.chars().count() <= 8 {
        "••••".to_string()
    } else {
        format!("••••{tail}")
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyDto {
    pub id: String,
    pub provider: String,
    /// The raw key for client-spent providers (OpenSubtitles — see module
    /// doc); a masked hint like `••••3f9a` when [`Self::masked`] is true.
    pub key: String,
    /// `key` is a hint, not the credential. The UI shows it read-only and
    /// offers replace-by-entering-a-new-one rather than an editable field.
    pub masked: bool,
    pub label: Option<String>,
    /// Which model this key is spent on; `null` = savi's default.
    pub model: Option<String>,
    /// 0 = usable; otherwise skip until this UTC instant (quota reset).
    pub exhausted_until_ms: i64,
    pub created_at_ms: i64,
}

impl ApiKeyDto {
    /// Build the wire row. A sealed row NEVER yields its plaintext here — the
    /// mask is derived from the ciphertext's tail, which is stable per row and
    /// tells two keys apart without being any part of either.
    fn from_row(row: ApiKeyRow) -> Self {
        let masked = row.sealed;
        let key = if masked {
            mask(&row.key_value)
        } else {
            row.key_value
        };
        Self {
            id: row.id,
            provider: row.provider,
            key,
            masked,
            label: row.label,
            model: row.model,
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
/// order). Sealed rows come back masked.
pub async fn get_api_keys(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(query): Query<KeysQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let rows = state
        .store
        .api_keys(&user, query.provider.as_deref())
        .await?;
    let keys: Vec<ApiKeyDto> =
        rows.into_iter().map(ApiKeyDto::from_row).collect();
    Ok(Json(serde_json::json!({ "keys": keys })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddKeyBody {
    provider: String,
    key: String,
    #[serde(default)]
    label: Option<String>,
    /// Which model to spend this key on. Omitted = savi's default for the
    /// provider, so "my billing, your model choice" needs no decision.
    #[serde(default)]
    model: Option<String>,
}

/// `POST /v2/api-keys` — store one key; answers the created row (masked for a
/// sealed provider, so the response shape matches what `GET` will later say).
pub async fn post_api_key(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<AddKeyBody>,
) -> ApiResult<Json<ApiKeyDto>> {
    if !PROVIDERS.contains(&body.provider.as_str()) {
        return Err(ApiError::bad_request(format!(
            "unknown provider {:?}: expected one of {PROVIDERS:?}",
            body.provider
        )));
    }
    let key = body.key.trim();
    if key.is_empty() || key.len() > 200 {
        return Err(ApiError::bad_request("key must be 1–200 characters"));
    }
    let label = body
        .label
        .as_deref()
        .map(str::trim)
        .filter(|l| !l.is_empty());
    if label.is_some_and(|l| l.len() > 64) {
        return Err(ApiError::bad_request("label too long (64 max)"));
    }
    let model = body
        .model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty());
    if model.is_some_and(|m| m.len() > 128) {
        return Err(ApiError::bad_request("model too long (128 max)"));
    }
    if model.is_some() && !is_sealed_provider(&body.provider) {
        return Err(ApiError::bad_request(
            "model is only meaningful for an LLM provider",
        ));
    }

    let limit_reached = || {
        ApiError::new(
            StatusCode::CONFLICT,
            format!(
                "key limit reached: at most {MAX_KEYS_PER_PROVIDER} per \
                 provider and {MAX_KEYS_TOTAL} in all. Delete one first"
            ),
        )
        .at("cloud.keys", "key_limit_reached")
    };
    // An early answer only, so a user at the cap is not asked for a seal
    // secret first. The store's own check is the one that holds under
    // concurrency.
    let held = state.store.api_keys(&user, None).await?;
    let same = held.iter().filter(|r| r.provider == body.provider).count();
    if same >= MAX_KEYS_PER_PROVIDER || held.len() >= MAX_KEYS_TOTAL {
        return Err(limit_reached());
    }

    let id = uuid::Uuid::new_v4().to_string();
    let sealed = is_sealed_provider(&body.provider);
    let key_value = if sealed {
        // 501, not 500: the deployment is missing configuration, which is the
        // operator's problem to fix — and refusing is the only safe answer,
        // since storing a billing credential in the clear is not a fallback.
        let seal = state.seal_key.as_ref().ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_IMPLEMENTED,
                "provider keys cannot be stored on this deployment \
                     (SAVI_KEY_SEAL_SECRET is not configured)",
            )
        })?;
        seal_value(seal, &user, &body.provider, &id, key)
    } else {
        key.to_string()
    };

    let row = ApiKeyRow {
        id,
        provider: body.provider.clone(),
        key_value,
        label: label.map(str::to_string),
        exhausted_until_ms: 0,
        created_at_ms: now_ms(),
        sealed,
        model: model.map(str::to_string),
    };
    let caps = KeyCaps {
        per_provider: MAX_KEYS_PER_PROVIDER,
        total: MAX_KEYS_TOTAL,
    };
    if !state.store.api_key_put(&user, row.clone(), caps).await? {
        return Err(limit_reached());
    }
    // Without this the new key would sit unused for up to USER_CHAIN_TTL —
    // long enough for the user to conclude it didn't work.
    if let Some(ai) = state.ai.as_ref() {
        ai.invalidate_user(&user);
    }
    Ok(Json(ApiKeyDto::from_row(row)))
}

/// `DELETE /v2/api-keys/{id}` — remove one key. 404 for an unknown or
/// foreign id (indistinguishable on purpose).
pub async fn delete_api_key(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    if state.store.api_key_delete(&user, &id).await? {
        // Deleting matters more than adding: a revoked key must stop being
        // spent now, not within a minute.
        if let Some(ai) = state.ai.as_ref() {
            ai.invalidate_user(&user);
        }
        Ok(Json(serde_json::json!({ "ok": true })))
    } else {
        Err(ApiError::new(StatusCode::NOT_FOUND, "no such key"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> TokenKey {
        TokenKey::from_base64(&B64.encode([3u8; 32])).unwrap()
    }

    fn row(provider: &str, value: &str, sealed: bool) -> ApiKeyRow {
        ApiKeyRow {
            id: "key-1".into(),
            provider: provider.into(),
            key_value: value.into(),
            label: None,
            exhausted_until_ms: 0,
            created_at_ms: 0,
            sealed,
            model: None,
        }
    }

    #[test]
    fn sealed_providers_are_all_known_providers() {
        for p in SEALED_PROVIDERS {
            assert!(
                PROVIDERS.contains(p),
                "{p} is sealed but not an accepted provider"
            );
        }
        assert!(
            !is_sealed_provider("opensubtitles"),
            "the client spends this one — it must stay raw"
        );
    }

    #[test]
    fn seal_roundtrips_for_its_own_row() {
        let sealed = seal_value(
            &key(),
            "user-1",
            "anthropic",
            "key-1",
            "sk-ant-abcdef123456",
        );
        assert!(
            !sealed.contains("sk-ant"),
            "ciphertext must not contain the key"
        );
        let opened =
            open_value(&key(), "user-1", &row("anthropic", &sealed, true))
                .unwrap();
        assert_eq!(opened, "sk-ant-abcdef123456");
    }

    #[test]
    fn a_sealed_key_does_not_open_for_another_row() {
        let sealed = seal_value(
            &key(),
            "user-1",
            "anthropic",
            "key-1",
            "sk-ant-abcdef123456",
        );
        assert!(
            open_value(&key(), "user-2", &row("anthropic", &sealed, true))
                .is_err(),
            "wrong user"
        );
        assert!(
            open_value(&key(), "user-1", &row("openai", &sealed, true))
                .is_err(),
            "wrong provider"
        );
    }

    #[test]
    fn dto_masks_sealed_rows_and_passes_plaintext_ones_through() {
        let dto = ApiKeyDto::from_row(row(
            "opensubtitles",
            "os-raw-key-value",
            false,
        ));
        assert_eq!(
            dto.key, "os-raw-key-value",
            "the client spends this one verbatim"
        );
        assert!(!dto.masked);

        let sealed = seal_value(
            &key(),
            "user-1",
            "anthropic",
            "key-1",
            "sk-ant-abcdef123456",
        );
        let dto = ApiKeyDto::from_row(row("anthropic", &sealed, true));
        assert!(dto.masked);
        assert!(dto.key.starts_with("••••"), "got {}", dto.key);
        assert!(
            !dto.key.contains("sk-ant"),
            "the mask must not leak the key"
        );
        assert!(
            dto.key.chars().count() <= 8,
            "a hint, not a slice: {}",
            dto.key
        );
    }

    #[test]
    fn short_values_mask_entirely() {
        assert_eq!(mask("abc"), "••••");
        assert_eq!(
            mask("12345678"),
            "••••",
            "8 chars is still too short to show a tail of 4"
        );
        assert_eq!(mask("123456789"), "••••6789");
    }
}
