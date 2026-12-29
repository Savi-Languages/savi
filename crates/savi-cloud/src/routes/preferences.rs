use super::{
    now_ms, ApiError, ApiResult, AppState, Arc, AuthUser, Deserialize, Json,
    Path, PlaybackPositionRow, SettingRow, State,
};

/// `GET /v2/settings` — every mutable setting for the authenticated user.
/// Settings are the deliberate LWW exception to the append-only event model
/// (CLAUDE.md: "mutable bits are last-write-wins").
pub async fn get_settings(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    let settings = state.store.settings(&user).await?;
    Ok(Json(serde_json::json!({ "settings": settings })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutSettingBody {
    value: serde_json::Value,
    /// Client clock, the LWW tiebreaker. Ties accept (`>=`) — see the store.
    updated_at_ms: i64,
}

/// Keys are app-defined names ("audioSync"), not user text — reject anything
/// that couldn't be one so junk rows can't accumulate under a stolen JWT.
fn valid_setting_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// `PUT /v2/settings/{key}` — last-write-wins upsert. Always answers with the
/// winning row, so a client that lost the race converges without a re-fetch.
pub async fn put_setting(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
    Json(body): Json<PutSettingBody>,
) -> ApiResult<Json<SettingRow>> {
    if !valid_setting_key(&key) {
        return Err(ApiError::bad_request("invalid setting key"));
    }
    // Cap the value size: settings are small config objects, not blob storage.
    const MAX_VALUE_BYTES: usize = 16 * 1024;
    if serde_json::to_vec(&body.value)
        .map(|v| v.len())
        .unwrap_or(usize::MAX)
        > MAX_VALUE_BYTES
    {
        return Err(ApiError::bad_request(
            "setting value too large (16 KiB max)",
        ));
    }
    let row = state
        .store
        .put_setting(&user, &key, body.value, body.updated_at_ms)
        .await?;
    if key == "saviRecordedHistoryComplete" {
        state.reading_evidence_cache.invalidate_user(&user);
    }
    Ok(Json(row))
}

/// The client sends the SHA-256 (lowercase hex) of the episode's durable
/// identity, never the identity itself: an `ingest:<library path>` key holds
/// `/` (which Firebase decodes from `%2F` before forwarding, splitting the
/// segment), can exceed any sane length, and names the show and episode in
/// every request log. A fixed-shape hash has none of those problems.
fn valid_episode_key(key: &str) -> bool {
    key.len() == 64
        && key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `GET /v2/playback-positions/{episodeKey}` — where this user left the
/// episode: the row, or `null` when nothing is stored. Deliberately not a 404:
/// a client must be able to tell "no position" from "no such route".
pub async fn get_playback_position(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(episode_key): Path<String>,
) -> ApiResult<Json<Option<PlaybackPositionRow>>> {
    if !valid_episode_key(&episode_key) {
        return Err(ApiError::bad_request(
            "invalid episode key (expected sha-256 hex)",
        ));
    }
    Ok(Json(
        state.store.playback_position(&user, &episode_key).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutPlaybackPositionBody {
    position_ms: i64,
    #[serde(default)]
    duration_ms: Option<i64>,
    updated_at_ms: i64,
}

/// `PUT /v2/playback-positions/{episodeKey}` — last-write-wins upsert of a
/// resume point. Always answers with the winning row.
///
/// The LWW clock is the client's, but never trusted past the server's: a
/// device whose clock reads 2100 would otherwise pin the row forever (there
/// is no delete). Clamping to "now" keeps a fast clock from winning more than
/// it has earned; a slow one still loses to writes within its skew, which is
/// the honest cost of client clocks.
pub async fn put_playback_position(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(episode_key): Path<String>,
    Json(body): Json<PutPlaybackPositionBody>,
) -> ApiResult<Json<PlaybackPositionRow>> {
    if !valid_episode_key(&episode_key) {
        return Err(ApiError::bad_request(
            "invalid episode key (expected sha-256 hex)",
        ));
    }
    if body.position_ms < 0
        || body.duration_ms.is_some_and(|d| d < 0)
        || body.updated_at_ms < 0
    {
        return Err(ApiError::bad_request(
            "positions and timestamps must be non-negative",
        ));
    }
    let row = PlaybackPositionRow {
        position_ms: body.position_ms,
        duration_ms: body.duration_ms,
        updated_at_ms: body.updated_at_ms.min(now_ms()),
    };
    let row = state
        .store
        .put_playback_position(&user, &episode_key, row)
        .await?;
    Ok(Json(row))
}
