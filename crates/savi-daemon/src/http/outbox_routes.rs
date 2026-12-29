use super::*;

#[derive(serde::Deserialize)]
pub(super) struct OutboxQuery {
    pub(super) limit: Option<u32>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OutboxAck {
    #[serde(default)]
    encounter_ids: Vec<String>,
    #[serde(default)]
    action_ids: Vec<String>,
    #[serde(default)]
    session_ids: Vec<String>,
}

/// Outbox drain (push-only sync). The client (the desktop shell) reads pending
/// events here and pushes them to the cloud under the user's token, then acks
/// the ids the cloud accepted. The daemon itself never talks to the cloud and
/// holds no credential — the cloud is the sole source of truth + Level-2
/// engine, so the word report is read from the cloud, not here.
pub(super) async fn get_outbox(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<AppState>>,
    Query(q): Query<OutboxQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let limit = q.limit.unwrap_or(500);
    let owner = state.outbox.drain(&headers)?;
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.0.as_deref());
    let encounters = store.pending_encounters(limit)?;
    let actions = store.pending_actions(limit)?;
    let sessions = store.pending_sessions(limit)?;
    // No review stream here — reviews originate in the UI and go straight to
    // the cloud (see docs/learning/review-algorithm.md), unlike engaged time,
    // which the extension writes through the daemon.
    let batch = savi_core::sync::EventBatch {
        encounters,
        actions,
        sessions,
        ..Default::default()
    };
    Ok(([("x-savi-outbox", "scoped-v1")], Json(batch)))
}

/// Mark outbox rows the cloud has accepted as synced. Idempotent.
pub(super) async fn post_outbox_ack(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<AppState>>,
    Json(body): Json<OutboxAck>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let owner = state.outbox.drain(&headers)?;
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.0.as_deref());
    store.mark_encounters_synced(&body.encounter_ids)?;
    store.mark_actions_synced(&body.action_ids)?;
    store.mark_sessions_synced(&body.session_ids)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ── Dictionary (JMdict hover/tap lookup) ─────────────────────────────────
