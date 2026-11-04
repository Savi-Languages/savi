//! Commit complete source snapshots after all bounded upload batches arrive.
//! CAS prevents an interrupted/older upload from replacing a newer transcript.
use super::{hash, VERSION};
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    AppState,
};
use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContentCommit {
    pub source_id: String,
    pub episode_id: String,
    pub expected_revision: i64,
    pub analysis_ids: Vec<String>,
    #[serde(default)]
    pub deleted: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub source_id: String,
    pub episode_id: String,
    pub revision: i64,
    pub analysis_ids: Vec<String>,
    pub deleted: bool,
    pub fingerprint: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceQuery {
    pub source_id: String,
}
pub async fn get(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(query): Query<SourceQuery>,
) -> ApiResult<Json<Option<Manifest>>> {
    if query.source_id.is_empty() || query.source_id.len() > 512 {
        return Err(ApiError::bad_request("Invalid source"));
    }
    Ok(Json(s.store.review_content(&user, &query.source_id).await?))
}
impl ContentCommit {
    pub fn manifest(&self, revision: i64) -> Manifest {
        let mut ids = self.analysis_ids.clone();
        ids.sort();
        ids.dedup();
        let episode = self.episode_id.replace(':', "_");
        let fingerprint = hash(
            &serde_json::to_string(&(VERSION, &episode, &ids, self.deleted))
                .unwrap(),
        );
        Manifest {
            source_id: self.source_id.clone(),
            episode_id: episode,
            revision,
            analysis_ids: ids,
            deleted: self.deleted,
            fingerprint,
        }
    }
}
pub fn item_source_key(item: &crate::watch_review::WatchItem) -> String {
    hash(
        &serde_json::to_string(&(
            &item.lang,
            item.episode_id.replace(':', "_"),
            item.line_start_ms,
            item.line_end_ms,
            &item.line_text,
            &item.context,
        ))
        .unwrap(),
    )
}
pub fn refresh_source(
    item: &mut crate::watch_review::WatchItem,
    job: &super::Job,
) {
    item.episode_id = job.line.episode_id.clone();
    item.show = job.line.show.clone();
    item.episode_title = job.line.episode_title.clone();
    item.line_start_ms = job.line.line_start_ms;
    item.line_end_ms = job.line.line_end_ms;
    item.line_text = job.line.line_text.clone();
    item.context = job.line.context.clone();
}
pub fn source_patch(job: &super::Job) -> serde_json::Value {
    serde_json::json!({"episodeId":job.line.episode_id,
        "show":job.line.show,
        "episodeTitle":job.line.episode_title,
        "lineStartMs":job.line.line_start_ms,
            "lineEndMs":job.line.line_end_ms,
            "lineText":job.line.line_text,
        "context":job.line.context})
}
pub async fn commit(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<ContentCommit>,
) -> ApiResult<Json<Manifest>> {
    if !body.deleted && !super::captured_upload_allowed(&s, &user).await? {
        return Err(ApiError::bad_request(
            "Background review and transcript sync must both be enabled",
        ));
    }
    if body.source_id.is_empty()
        || body.source_id.len() > 512
        || body.episode_id.is_empty()
        || body.episode_id.len() > 512
        || body.expected_revision < 0
        || body.analysis_ids.len() > 10000
        || (body.deleted && !body.analysis_ids.is_empty())
        || (!body.deleted && body.analysis_ids.is_empty())
        || body.analysis_ids.iter().any(|id| {
            id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit())
        })
    {
        return Err(ApiError::bad_request("Invalid content snapshot"));
    }
    let Some(manifest) = s.store.review_commit_content(&user, &body).await?
    else {
        return Err(ApiError::new(
            axum::http::StatusCode::CONFLICT,
            "A newer transcript snapshot exists; refresh the source before \
                 replacing it",
        ));
    };
    Ok(Json(manifest))
}

pub fn job_source_key(job: &super::Job) -> String {
    hash(
        &serde_json::to_string(&(
            &job.line.lang,
            job.line.episode_id.replace(':', "_"),
            job.line.line_start_ms,
            job.line.line_end_ms,
            &job.line.line_text,
            &job.line.context,
        ))
        .unwrap(),
    )
}

/// Hovers can carry less surrounding text than a prepared source snapshot.
pub fn cue_key(job: &super::Job) -> String {
    hash(
        &serde_json::to_string(&(
            &job.line.lang,
            job.line.episode_id.replace(':', "_"),
            job.line.line_start_ms,
            &job.line.line_text,
        ))
        .unwrap(),
    )
}
