//! Small, read-only knowledge overlays for client-cached transcript annotations.
//! No transcript storage, migrations, AI, or account-independent result cache.
use crate::{auth::AuthUser, error::{ApiError, ApiResult}, AppState};
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;

#[derive(Deserialize)]
pub struct CoverageBody {
    lang: String,
    terms: Vec<Term>,
    previous: Option<String>,
}
#[derive(Deserialize, serde::Serialize)]
struct Term { lemma: String, surface: String, reportable: bool }

pub async fn coverage(State(s): State<Arc<AppState>>, AuthUser(user): AuthUser, Json(body): Json<CoverageBody>) -> ApiResult<Json<Value>> {
    if body.terms.len() > 10_000 || body.previous.as_ref().is_some_and(|v| v.len() > 128)
        || body.terms.iter().any(|t| t.lemma.is_empty() || t.lemma.len() > 1000 || t.surface.len() > 1000)
        || body.terms.iter().map(|t| t.lemma.len() + t.surface.len()).sum::<usize>() > 500_000 {
        return Err(ApiError::bad_request("Coverage request exceeds limits"));
    }
    if s.analyzers.get(&body.lang).is_none() { return Err(ApiError::bad_request("Unsupported language")); }
    let projection = crate::routes::projections(&s, &user, &body.lang).await?;
    let prior = savi_core::vocab::buckets_from_aggs(&projection.aggs);
    let knowledge = crate::reading_knowledge::ReadingKnowledge::with_projection(&s, &user, &body.lang, projection.clone()).await?;
    let labels: Vec<Value> = body.terms.iter().map(|t| {
        let bucket = if t.reportable { prior.get(&t.lemma) } else { None };
        let status = knowledge.status(&t.lemma, &t.surface, t.reportable);
        json!({"bucket": bucket, "status": status})
    }).collect();
    // Hash the relevant output, not an event watermark: unrelated encounters
    // must not force another download. Recompute after each request so cache
    // invalidation, time-sensitive evidence, and multi-instance TTL still apply.
    let revision = format!("{:x}", Sha256::digest(serde_json::to_vec(&(&body.lang, &body.terms, &labels)).expect("JSON values serialize")));
    Ok(Json(if body.previous.as_deref() == Some(revision.as_str()) {
        json!({"revision": revision})
    } else { json!({"revision": revision, "labels": labels}) }))
}
