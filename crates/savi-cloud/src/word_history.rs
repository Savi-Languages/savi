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

pub async fn history(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
    Json(request): Json<Request>,
) -> ApiResult<Json<Value>> {
    let term = request.term.trim();
    if term.is_empty() || term.len() > 512 || term.contains('\0') {
        return Err(ApiError::bad_request("Choose a word or short phrase"));
    }
    let (encounters, reviews) =
        state.store.word_history(&user, &lang, term).await?;
    let mut events = vec![];
    // Keep exact hits even for old or unsupported languages. Use the
    // same analyzer as the vocabulary fold for recent single-word forms.
    let mut analyzer = None;
    let mut seen = std::collections::HashMap::new();
    for e in encounters {
        if events.len() >= 100 {
            break;
        }
        if e.surface != term {
            if e.surface.len() > 512 {
                continue;
            }
            let Some(a) =
                analyzer.get_or_insert_with(|| state.analyzers.get(&lang))
            else {
                continue;
            };
            if !*seen.entry(e.surface.clone()).or_insert_with(|| {
                let words = a.reportable_lemmas(&e.surface);
                words.len() == 1 && words[0].lemma == term
            }) {
                continue;
            }
        }
        let context = e.encounter_context.as_str();
        if matches!(context, "review_production" | "review_comprehension") {
            // The paired rating carries the sense and the actual outcome.
            continue;
        }
        events.push(json!({
            "id": e.id,
            "at": e.occurred_at_ms,
            "kind": activity(e.source.as_deref().unwrap_or(""), context),
            "meaning": e.gloss.filter(|g| g.len() <= 512),
        }));
    }
    for r in reviews {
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
    Ok(Json(json!({"events":events})))
}
