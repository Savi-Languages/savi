use super::{
    head_key, legacy_key, not_found, part_key, store, ApiError, ApiResult,
    AppState, Arc, AuthUser, ChatSessionDto, Json, Path, Query, SessionDetail,
    SessionsQuery, State,
};

/// `GET /v2/chat/sessions[?lang=]` — metadata only, newest first.
pub async fn get_sessions(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<SessionsQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let rows = state.store.chat_sessions(&user, q.lang.as_deref()).await?;
    let sessions: Vec<ChatSessionDto> =
        rows.into_iter().map(ChatSessionDto::from).collect();
    Ok(Json(serde_json::json!({ "sessions": sessions })))
}

/// `GET /v2/chat/sessions/{id}` — metadata plus the transcript, for resume.
pub async fn get_session(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<SessionDetail>> {
    let objects = store(&state)?;
    // A tombstone reads as no scene at all: its transcript is gone, and
    // saying 410 here would confirm that a deleted scene once existed to
    // anyone who can guess an id. Writers are the ones who need to know.
    let row = state
        .store
        .chat_session(&user, &id)
        .await?
        .filter(|r| r.deleted_at_ms.is_none())
        .ok_or_else(not_found)?;

    // Every object for this scene in one blocking hop: the store is a
    // same-region HTTP call, so N small reads is N fast reads, and doing them
    // on the async runtime would block it.
    // Derived, never `row.object_key` — see [`legacy_key`]. The split head
    // first; a scene saved before the split has only the legacy object.
    let head = head_key(&user, &id)?;
    let legacy = legacy_key(&user, &id)?;
    let parts: Vec<String> = (0..row.part_count.max(0))
        .map(|seq| part_key(&user, &id, seq))
        .collect::<Result<_, _>>()?;
    let read = tokio::task::spawn_blocking(move || {
        let head = match objects.get(&head) {
            Ok(None) => objects.get(&legacy),
            other => other,
        };
        let parts: Vec<_> = parts.iter().map(|k| objects.get(k)).collect();
        (head, parts)
    })
    .await
    .map_err(|e| ApiError::internal(format!("object task: {e}")))?;

    // `None` means the object is ABSENT — the row outlived it, which is a real
    // and permanent state of the world, and the client is told so.
    //
    // Bytes that will not parse are NOT that. This used to be
    // `from_slice(&b).ok()`, which made corruption indistinguishable from
    // absence: both arrived as `transcript: null`, and no amount of care on
    // the client could tell them apart, so the one honest thing it could say
    // was "missing or unusable". Absence is the client's business; a head
    // object we wrote and cannot read back is ours, and it belongs in the
    // Cloud Run logs with a 500 against it.
    let transcript = match read.0 {
        Err(e) => {
            return Err(ApiError::internal(format!(
                "could not read the transcript: {e}"
            )));
        }
        Ok(None) => None,
        Ok(Some(bytes)) => {
            Some(serde_json::from_slice(&bytes).map_err(|e| {
                ApiError::internal(format!(
                    "the stored transcript is not valid JSON: {e}"
                ))
                .at("cloud.chat", "scene_head_malformed")
            })?)
        }
    };
    // A part that will not read is `null` IN PLACE. Dropping it would shift
    // every later turn up and silently rewrite the conversation.
    //
    // Deliberately NOT the head's treatment, and the asymmetry is the point: a
    // scene with no head cannot be opened at all, so failing loudly costs
    // nothing and buys a log line. A scene with one corrupt turn out of twelve
    // is still worth reading, and a 500 there would throw away eleven good
    // turns to report the twelfth.
    let parts = read
        .1
        .into_iter()
        .map(|r| {
            r.ok()
                .flatten()
                .and_then(|b| serde_json::from_slice(&b).ok())
        })
        .collect();
    Ok(Json(SessionDetail {
        session: row.into(),
        transcript,
        parts,
    }))
}
