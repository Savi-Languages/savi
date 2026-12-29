use super::{
    evidence_version, json, now_ms, ApiError, ApiResult, AppState, Arc,
    AuthUser, Deserialize, Evidence, Json, Pick, Query, Serialize, State,
    Value,
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Assessment {
    pub id: String,
    pub lang: String,
    #[serde(default)]
    pub evidence_version: String,
    pub status: String,
    pub line_text: String,
    pub show: String,
    pub reason: String,
    pub model: Option<String>,
    pub checked_at_ms: i64,
    pub retry_at_ms: i64,
    pub pick: Option<Pick>,
    pub evidence: Vec<Evidence>,
    pub knowledge_observed_at_ms: Option<i64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSnapshot {
    pub lang: String,
    pub observed_at_ms: i64,
    pub entries: Vec<KnowledgeEntry>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeEntry {
    pub text: String,
    pub method: String,
    pub interval_days: i64,
    pub suspended: bool,
    pub reviewed: bool,
}

pub async fn get_knowledge_status(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(query): Query<crate::targets::TargetQuery>,
) -> ApiResult<Json<Value>> {
    if query.lang.is_empty() || query.lang.len() > 20 {
        return Err(ApiError::bad_request(
            "Invalid learning evidence language",
        ));
    }
    let Some(raw) = s
        .store
        .watch_context_get(&user, &format!("anki:{}", query.lang))
        .await?
    else {
        return Ok(Json(json!({"available":false,"lang":query.lang})));
    };
    let snapshot =
        serde_json::from_str::<KnowledgeSnapshot>(&raw).map_err(|_| {
            ApiError::internal("Stored Anki evidence is unreadable")
        })?;
    if snapshot.lang != query.lang {
        return Err(ApiError::internal(
            "Stored Anki evidence language mismatch",
        ));
    }
    Ok(Json(json!({
        "available": true,
        "lang": snapshot.lang,
        "observedAtMs": snapshot.observed_at_ms,
        "entries": snapshot.entries.len(),
    })))
}

pub async fn put_knowledge(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(b): Json<KnowledgeSnapshot>,
) -> ApiResult<Json<Value>> {
    if crate::review_pipeline::enabled(&s, &user).await?
        || s.store.review_imported(&user).await?
    {
        return Err(ApiError::bad_request(
            "Savi owns this vocabulary baseline; \
             recurring Anki snapshots are disabled",
        ));
    }
    if b.lang.is_empty()
        || b.lang.len() > 20
        || b.observed_at_ms <= 0
        || b.observed_at_ms > now_ms() + 60000
        || b.entries.len() > 10000
        || b.entries.iter().any(|e| {
            e.text.is_empty()
                || e.text.len() > 2000
                || e.method.len() > 100
                || e.interval_days < 0
        })
    {
        return Err(ApiError::bad_request(
            "Invalid learning evidence snapshot",
        ));
    }
    let text = serde_json::to_string(&b).unwrap();
    if text.len() > 1500000 {
        return Err(ApiError::bad_request(
            "Learning evidence snapshot too large",
        ));
    }
    let key = format!("anki:{}", b.lang);
    if let Some(old) = s.store.watch_context_get(&user, &key).await? {
        if serde_json::from_str::<KnowledgeSnapshot>(&old)
            .is_ok_and(|v| v.observed_at_ms > b.observed_at_ms)
        {
            return Ok(Json(
                json!({"saved":false,"reason":"newer_snapshot_exists"}),
            ));
        }
    }
    s.store.watch_context_put(&user, &key, &text).await?;
    s.reading_evidence_cache.invalidate_user(&user);
    Ok(Json(json!({"saved":true,"entries":b.entries.len()})))
}

/// Personal recommendation policy; an explicit account preference, never a
/// mutation of the word-knowledge projection or a default for other learners.
pub async fn knowledge_baseline(
    s: &AppState,
    user: &str,
) -> ApiResult<&'static str> {
    Ok(
        if s.store
            .settings(user)
            .await?
            .get("saviRecordedHistoryComplete")
            .is_some_and(|row| row.value == true)
        {
            "recorded_history_complete"
        } else {
            "open_world"
        },
    )
}
