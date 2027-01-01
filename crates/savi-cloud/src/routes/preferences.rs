use super::{
    now_ms, ApiError, ApiResult, AppState, Arc, AuthUser, Deserialize, Json,
    Path, PlaybackPositionRow, Serialize, SettingRow, State,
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

fn validate_setting(key: &str, value: &serde_json::Value) -> ApiResult<()> {
    if !valid_setting_key(key) {
        return Err(ApiError::bad_request("invalid setting key"));
    }
    // Cap the value size: settings are small config objects, not blob storage.
    const MAX_VALUE_BYTES: usize = 16 * 1024;
    if serde_json::to_vec(value)
        .map(|v| v.len())
        .unwrap_or(usize::MAX)
        > MAX_VALUE_BYTES
    {
        return Err(ApiError::bad_request(
            "setting value too large (16 KiB max)",
        ));
    }
    Ok(())
}

/// `PUT /v2/settings/{key}` — last-write-wins upsert. Always answers with the
/// winning row, so a client that lost the race converges without a re-fetch.
pub async fn put_setting(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
    Json(body): Json<PutSettingBody>,
) -> ApiResult<Json<SettingRow>> {
    validate_setting(&key, &body.value)?;
    let row = state
        .store
        .put_setting(&user, &key, body.value, body.updated_at_ms)
        .await?;
    if key == "saviRecordedHistoryComplete" {
        state.reading_evidence_cache.invalidate_user(&user);
    }
    Ok(Json(row))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConditionalSettingBody {
    expected_version: i64,
    value: String,
    updated_at_ms: i64,
}

/// A new route prevents an older server from silently treating a
/// conditional offline mix save as an unconditional replacement.
pub async fn put_setting_if_version(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
    Json(body): Json<ConditionalSettingBody>,
) -> ApiResult<Json<SettingRow>> {
    let mix = key.strip_prefix("offlineMix1_").is_some_and(|suffix| {
        suffix.len() == 24 && suffix.bytes().all(|b| b.is_ascii_hexdigit())
    });
    if !mix || body.expected_version < 0 || body.value.is_empty() {
        return Err(ApiError::bad_request("invalid conditional mix save"));
    }
    let value = serde_json::Value::String(body.value);
    validate_setting(&key, &value)?;
    let row = state
        .store
        .write_setting(
            &user,
            &key,
            value,
            body.updated_at_ms,
            Some(body.expected_version),
        )
        .await?
        .ok_or_else(|| {
            ApiError::new(
                axum::http::StatusCode::CONFLICT,
                "The account mix changed. Check it again.",
            )
        })?;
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

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RecallSample {
    cue: u32,
    reading: Option<u16>,
    listening: Option<u16>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecallMark {
    slot: i16,
    at: i64,
    anchor: i64,
    #[serde(default)]
    samples: Vec<RecallSample>,
    result: Option<bool>,
}

/// The first baseline wins. Later answers belong to that baseline,
/// even after a delayed offline write. A null answer is an explicit skip.
pub async fn episode_recall(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
    Json(mark): Json<RecallMark>,
) -> ApiResult<Json<Vec<RecallMark>>> {
    let invalid = || ApiError::bad_request("invalid episode recall sample");
    if !valid_episode_key(&key)
        || !(0..=10).contains(&mark.slot)
        || mark.anchor <= 0
        || mark.at < mark.anchor
        || mark.at > savi_core::event::now_ms() + 300_000
    {
        return Err(invalid());
    }
    if mark.slot == 0 {
        if mark.result.is_some()
            || mark.at != mark.anchor
            || !(1..=5).contains(&mark.samples.len())
            || mark.samples.windows(2).any(|s| s[0].cue >= s[1].cue)
            || mark.samples.iter().any(|s| {
                s.reading.is_some_and(|n| n > 10000)
                    || s.listening.is_some_and(|n| n > 10000)
            })
        {
            return Err(invalid());
        }
    } else {
        let existing = state.store.recall(&user, &key, 0, None).await?;
        let Some(first) = existing.first() else {
            return Err(invalid());
        };
        let base: RecallMark =
            serde_json::from_str(first).map_err(|_| invalid())?;
        if !mark.samples.is_empty()
            || mark.anchor != base.anchor
            || mark.slot as usize > base.samples.len() * 2
        {
            return Err(invalid());
        }
        // Offline devices may disagree on wall time. Require the prior
        // slot and the same baseline, preserving each actual response time.
        if !existing.iter().any(|s| {
            serde_json::from_str::<RecallMark>(s)
                .is_ok_and(|m| m.slot == mark.slot - 1)
        }) {
            return Err(invalid());
        }
    }
    let record = serde_json::to_string(&mark).map_err(|_| invalid())?;
    let rows = state
        .store
        .recall(&user, &key, mark.slot, Some(&record))
        .await?;
    let data = rows
        .iter()
        .map(|s| serde_json::from_str(s))
        .collect::<Result<Vec<RecallMark>, _>>()
        .map_err(|_| invalid())?;
    Ok(Json(data))
}
