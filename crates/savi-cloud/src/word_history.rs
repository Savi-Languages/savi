//! A word timeline exposes study evidence without returning raw source
//! labels, scene text, recordings or the full event stream.
use crate::auth::AuthUser;
use crate::error::{ApiError, ApiResult};
use crate::AppState;
use axum::extract::{Path, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Deserialize)]
pub struct Request {
    term: String,
    through: Option<i64>,
}

fn activity(source: &str, context: &str) -> &'static str {
    if context == "review_audio" {
        return "listening";
    }
    if context == "hover_glossed" {
        return "lookup";
    }
    match source {
        s if s.starts_with("chat:spoken:") => "reply",
        s if s.starts_with("chat:echo:") => "echo",
        s if s.starts_with("chat:read:") || s == "reader:read" => "reading",
        s if s.starts_with("chat:heard:")
            || s.starts_with("ambient:")
            || s == "reader:listen" =>
        {
            "listening"
        }
        _ => "encounter",
    }
}

fn validated_term<'a>(lang: &str, request: &'a Request) -> ApiResult<&'a str> {
    let term = request.term.trim();
    if term.is_empty()
        || term.len() > 512
        || term.contains('\0')
        || lang.is_empty()
        || lang.len() > 64
        || lang.contains('\0')
    {
        return Err(ApiError::bad_request("Choose a word or short phrase"));
    }
    Ok(term)
}

pub async fn clear(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
    Json(request): Json<Request>,
) -> ApiResult<Json<Value>> {
    let term = validated_term(&lang, &request)?;
    let through = request
        .through
        .filter(|t| *t > 0 && *t <= savi_core::event::now_ms())
        .ok_or_else(|| {
            ApiError::bad_request("Reopen the timeline before clearing")
        })?;
    let cutoff = state
        .store
        .history_cutoff(&user, &lang, term, Some(through))
        .await?;
    Ok(Json(json!({"clearedThrough":cutoff})))
}

// One page of distinct surfaces per request. The derived index is shared
// across words within this account and language. A large first import can
// keep making progress without tying up request workers or returning text.
async fn index_forms(
    state: &AppState,
    user: &str,
    lang: &str,
) -> ApiResult<bool> {
    let mut pending = state.store.pending_history_forms(user, lang).await?;
    if pending.is_empty() {
        return Ok(false);
    }
    let Some(analyzer) = state.analyzers.get(lang) else {
        return Ok(false);
    };
    let more = pending.len() > 500;
    pending.truncate(500);
    let forms = tokio::task::spawn_blocking(move || {
        pending
            .into_iter()
            .map(|surface| {
                let mut words = analyzer.reportable_lemmas(&surface);
                let lemma = (words.len() == 1).then(|| words.remove(0).lemma);
                (surface, lemma)
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|_| ApiError::internal("Cannot index word forms".to_owned()))?;
    state.store.index_history_forms(user, lang, forms).await?;
    Ok(more)
}

pub async fn history(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
    Json(request): Json<Request>,
) -> ApiResult<Json<Value>> {
    let term = validated_term(&lang, &request)?;
    let as_of = savi_core::event::now_ms();
    let indexing = index_forms(&state, &user, &lang).await?;
    let (encounters, reviews) =
        state.store.word_history(&user, &lang, term).await?;
    let checks = state.store.history_checks(&user, &lang, term).await?;
    let cutoff = state.store.history_cutoff(&user, &lang, term, None).await?;
    let current = |at: i64| cutoff.is_none_or(|t| at > t);
    let first = encounters
        .last()
        .map(|e| e.occurred_at_ms)
        .into_iter()
        .chain(reviews.last().map(|r| r.occurred_at_ms))
        .chain(checks.last().map(|c| c.at))
        .filter(|at| current(*at))
        .min();
    let mut events = vec![];
    for e in encounters
        .into_iter()
        .filter(|e| {
            current(e.occurred_at_ms) && !checks.iter().any(|c| c.id == e.id)
        })
        .take(100)
    {
        let context = e.encounter_context.as_str();
        events.push(json!({
            "id": e.id,
            "at": e.occurred_at_ms,
            "kind": activity(e.source.as_deref().unwrap_or(""), context),
            "meaning": e.gloss.filter(|g| g.len() <= 512),
        }));
    }
    for r in reviews
        .into_iter()
        .filter(|r| current(r.occurred_at_ms))
        .take(100)
    {
        if !(1..=4).contains(&r.rating) {
            continue;
        }
        events.push(json!({
            "id": r.id,
            "at": r.occurred_at_ms,
            "kind": "rating",
            "meaning": (r.gloss.len() <= 512).then_some(r.gloss),
            "sense": (r.sense_key.len() <= 512).then_some(r.sense_key),
            "direction": r.direction,
            "rating": r.rating,
        }));
    }
    for c in checks.into_iter().filter(|c| current(c.at)).take(100) {
        events.push(
            json!({"id":c.id,"at":c.at,"kind":"check","direction":c.direction,
            "rating":c.rating,"itemId":c.item_id}),
        );
    }
    Ok(Json(
        json!({"events":events,"clearedThrough":cutoff,"firstAt":first,
            "indexing":indexing,"asOf":as_of}),
    ))
}
