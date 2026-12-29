use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AmbientLangsBody {
    /// The languages ambient capture may record, as BCP-47 codes. Normalized
    /// to base subtags daemon-side, so `["fr-CA"]` and `["FR"]` both mean `fr`.
    pub(super) langs: Vec<String>,
}

/// Scope ambient capture to the language(s) the user is actually studying.
///
/// The target language lives in the cloud (`targetLanguage` in the settings
/// KV) and the daemon holds no cloud credential, so — exactly like
/// `POST /v2/auth/trust` — the desktop webview reads it and pushes it here, on
/// boot and whenever it changes.
///
/// In-memory only. If this is never called (daemon running before sign-in, no
/// webview open), the permissive `ambient_langs` config default stands, which
/// is the deliberate failure direction: recording a language the user is not
/// studying costs some rows the language selector hides, while dropping the
/// one they ARE studying loses data that cannot be recovered.
///
/// An empty (or all-blank) list is rejected rather than applied: "record
/// nothing" is not a language scope, it is ambient capture turned off, and
/// silently doing that from a client bug would look exactly like the tap
/// having broken.
pub(super) async fn post_config_ambient_langs(
    State(state): State<Arc<AppState>>,
    Json(body): Json<AmbientLangsBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.langs.iter().all(|l| normalize_lang(l).is_empty()) {
        return Err(ApiError::bad_request(
            "langs must contain at least one non-empty language code",
        ));
    }
    let langs = state.set_ambient_langs(&body.langs);
    Ok(Json(serde_json::json!({ "ok": true, "langs": langs })))
}

// ── Episodes ─────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SelfAudioBody {
    /// Is Savi making sound right now? Sent `true` when an utterance or the
    /// player starts and re-sent every few seconds while it lasts, `false`
    /// when it stops.
    pub(super) playing: bool,
}

/// Savi's own audio started or stopped (the reviewer speaking a card, the
/// re-listen player). While it is playing, ambient records nothing at all —
/// see [`AppState::ambient_should_skip`].
pub(super) async fn post_self_audio(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SelfAudioBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    state.note_self_audio(body.playing);
    Ok(Json(serde_json::json!({ "ok": true })))
}
