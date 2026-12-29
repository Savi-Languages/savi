use super::{
    gone, head_key, legacy_key, not_found, now_ms, part_key, remove_refused,
    require_consent, store, ApiError, ApiResult, AppState, AppendTurnBody, Arc,
    AuthUser, ChatSessionDto, ChatSessionRow, ChatWrite, Json, Path,
    SaveSessionBody, State, StatusCode, MAX_PARTS, MAX_TRANSCRIPT_BYTES,
};

/// `POST /v2/chat/sessions` — create or replace one scene.
pub async fn post_session(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<SaveSessionBody>,
) -> ApiResult<Json<ChatSessionDto>> {
    let objects = store(&state)?;
    require_consent(&state, &user).await?;
    if body.lang.trim().is_empty() {
        return Err(ApiError::bad_request("lang is required"));
    }
    // Validated BEFORE anything is written, because it becomes a path segment.
    let key = head_key(&user, &body.id)?;
    // Cheap early refusal. The conditional row write below is what actually
    // decides; this only spares writing an object that would be removed.
    if let Some(existing) = state.store.chat_session(&user, &body.id).await? {
        if existing.deleted_at_ms.is_some() {
            return Err(gone());
        }
    }

    let bytes = serde_json::to_vec(&body.transcript).map_err(|e| {
        ApiError::bad_request(format!("transcript is not serializable: {e}"))
    })?;
    if bytes.len() > MAX_TRANSCRIPT_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "transcript too large",
        )
        .at("cloud.chat", "too_large"));
    }

    // Object BEFORE row, deliberately. A row pointing at nothing is a scene
    // that lists but will not open; an object with no row is invisible and
    // harmless. Fail in the direction that leaves nothing broken on screen.
    let put_key = key.clone();
    let put_objects = objects.clone();
    tokio::task::spawn_blocking(move || {
        put_objects.put(&put_key, bytes, "application/json")
    })
    .await
    .map_err(|e| ApiError::internal(format!("object task: {e}")))?
    .map_err(|e| {
        ApiError::internal(format!("could not store the transcript: {e}"))
            .at("cloud.chat", "scene_unsaved")
    })?;

    let row = ChatSessionRow {
        id: body.id,
        lang: body.lang,
        title: body.title,
        goal: body.goal,
        target_lemmas: body.target_lemmas.join(","),
        covered_lemmas: body.covered_lemmas.join(","),
        turn_count: body.turn_count,
        outcome: body.outcome,
        object_key: key.clone(),
        // The store takes the GREATEST of this and what is already there, so
        // re-planning a scene rewrites the head without stranding its turns.
        part_count: 0,
        started_at_ms: body.started_at_ms,
        ended_at_ms: body.ended_at_ms,
        updated_at_ms: now_ms(),
        deleted_at_ms: None,
    };
    match state.store.chat_session_put(&user, row.clone()).await? {
        ChatWrite::Done(()) => Ok(Json(row.into())),
        // Deleted between the check above and here. The head just put may
        // have landed AFTER the delete removed it, so it goes again.
        ChatWrite::Deleted | ChatWrite::Missing => {
            remove_refused(objects, key).await?;
            Err(gone())
        }
    }
}

/// `POST /v2/chat/sessions/{id}/turns` — append one turn to a saved scene.
///
/// The scene must already exist: a turn with no head is a transcript with no
/// beginning, and creating one implicitly would hide a client that never saved
/// the scene at all.
pub async fn post_turn(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(body): Json<AppendTurnBody>,
) -> ApiResult<Json<ChatSessionDto>> {
    let objects = store(&state)?;
    require_consent(&state, &user).await?;
    if body.seq < 0 || body.seq >= MAX_PARTS {
        return Err(ApiError::bad_request(format!(
            "seq must be within 0..{MAX_PARTS}"
        )));
    }
    let key = part_key(&user, &id, body.seq)?;

    let Some(row) = state.store.chat_session(&user, &id).await? else {
        return Err(not_found());
    };
    if row.deleted_at_ms.is_some() {
        return Err(gone());
    }

    let bytes = serde_json::to_vec(&body.part).map_err(|e| {
        ApiError::bad_request(format!("turn is not serializable: {e}"))
    })?;
    if bytes.len() > MAX_TRANSCRIPT_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "turn too large",
        ));
    }

    // Object before row, as everywhere here: a `part_count` that outruns the
    // objects it counts would make the whole scene unreadable, where an object
    // the count has not reached yet is simply not read.
    let put_key = key.clone();
    let put_objects = objects.clone();
    tokio::task::spawn_blocking(move || {
        put_objects.put(&put_key, bytes, "application/json")
    })
    .await
    .map_err(|e| ApiError::internal(format!("object task: {e}")))?
    .map_err(|e| {
        ApiError::internal(format!("could not store the turn: {e}"))
    })?;

    let turn = crate::store::ChatTurnUpdate {
        covered_lemmas: body.covered_lemmas.join(","),
        turn_count: body.turn_count,
        outcome: body.outcome,
        part_count: body.seq + 1,
        ended_at_ms: body.ended_at_ms,
        updated_at_ms: now_ms(),
    };
    // A conditional UPDATE, not an upsert of the row read above: a DELETE
    // that stamped the row since then must stay deleted. Refused, the object
    // just written belongs to a scene nobody will read, so it goes too — and
    // it may have landed after the delete's own cleanup, so only this request
    // can remove it.
    match state
        .store
        .chat_session_append(&user, &row.id, turn)
        .await?
    {
        ChatWrite::Done(updated) => Ok(Json(updated.into())),
        ChatWrite::Deleted => {
            remove_refused(objects, key).await?;
            Err(gone())
        }
        ChatWrite::Missing => {
            remove_refused(objects, key).await?;
            Err(not_found())
        }
    }
}

/// `DELETE /v2/chat/sessions/{id}` — tombstone the row, remove the transcript.
///
/// Idempotent: deleting a tombstone re-runs the object cleanup, which is how
/// a delete that failed part-way is finished.
pub async fn delete_session(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let objects = store(&state)?;
    // The marker FIRST, objects second. Every writer's row write is
    // conditional on the marker, so after this returns no write can count a
    // part this cleanup does not see: one that won the race is in the
    // `part_count` returned here, and one that lost removes its own object.
    // The other order — snapshot `part_count`, delete, then drop the row —
    // let an append slip a part in between and leave it in the bucket.
    let Some(row) = state
        .store
        .chat_session_tombstone(&user, &id, now_ms())
        .await?
    else {
        return Err(not_found());
    };

    // If this fails, the tombstone stays and the delete can be retried; the
    // scene is already gone from the list and from GET.
    // Every key this scene can have, derived rather than read from the row:
    // both head locations, because a scene saved before the split and
    // re-saved after it has BOTH, and deleting only the one the row named
    // left the other behind.
    let heads = [head_key(&user, &id)?, legacy_key(&user, &id)?];
    let parts: Vec<String> = (0..row.part_count.max(0))
        .map(|seq| part_key(&user, &id, seq))
        .collect::<Result<_, _>>()?;
    tokio::task::spawn_blocking(move || {
        // Parts first, heads last — the order a reader would notice least
        // if it stopped part-way. The tombstone keeps `part_count`, so a
        // retry finds every part either way.
        for key in parts.iter().chain(&heads) {
            objects.delete(key)?;
        }
        Ok::<_, crate::objects::ObjectError>(())
    })
    .await
    .map_err(|e| ApiError::internal(format!("object task: {e}")))?
    .map_err(|e| {
        ApiError::internal(format!("could not delete the transcript: {e}"))
            .at("cloud.chat", "scene_delete_incomplete")
    })?;

    Ok(Json(serde_json::json!({ "ok": true })))
}
