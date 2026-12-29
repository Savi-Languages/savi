use crate::{
    episode_store, library::push_episode, library_sources, normalize_lang,
    valid_id, ApiError, AppState, EpisodeSummary,
};
use axum::{
    extract::{Query, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    cmp::Reverse,
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::Arc,
    time::UNIX_EPOCH,
};

/// Visit the flat legacy layout and per-show folders. Hidden capture and
/// take stores are not finished recordings.
pub(super) fn visit_sidecars(
    library: &Path,
    mut visit: impl FnMut(String, PathBuf),
) -> io::Result<()> {
    for entry in fs::read_dir(library)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if let Some(id) = name.strip_suffix(".sidecar.json") {
            visit(id.to_owned(), entry.path());
        } else if entry.file_type().is_ok_and(|t| t.is_dir()) {
            let Ok(children) = fs::read_dir(entry.path()) else {
                continue;
            };
            for child in children.flatten() {
                let name_in_show = child.file_name();
                if let Some(id) =
                    name_in_show.to_string_lossy().strip_suffix(".sidecar.json")
                {
                    visit(format!("{name}/{id}"), child.path());
                }
            }
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub(super) struct Params {
    lang: String,
    limit: Option<usize>,
    after: Option<String>,
}

pub(super) async fn recent(
    State(state): State<Arc<AppState>>,
    Query(query): Query<Params>,
) -> Result<Json<Value>, ApiError> {
    if query.lang.is_empty()
        || query.lang.len() > 20
        || query.after.as_ref().is_some_and(|c| c.len() > 2048)
    {
        return Err(ApiError::bad_request("Invalid recordings page"));
    }
    let after: Option<(i64, String)> = query
        .after
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| ApiError::bad_request("Invalid recordings cursor"))?;
    let limit = query.limit.unwrap_or(12).clamp(1, 24);
    let lang = normalize_lang(&query.lang);
    let roots = library_sources::roots(&state.config.library_dir);
    let mut paths = Vec::new();
    for (index, library) in roots.iter().enumerate() {
        let scan = visit_sidecars(library, |id, path| {
            if !valid_id(&id) {
                return;
            }
            let modified = path
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |v| v.as_millis() as i64);
            if after.as_ref().is_none_or(|(ts, key)| {
                modified < *ts || (modified == *ts && &id > key)
            }) {
                paths.push((Reverse(modified), id, index));
            }
        });
        if let Err(error) = scan {
            if library == &state.config.library_dir {
                return Err(ApiError::internal(format!(
                    "library dir: {error}"
                )));
            }
        }
    }
    paths.sort_unstable();
    let mut stores = HashMap::new();
    let mut episodes: Vec<EpisodeSummary> = Vec::new();
    for (modified, id, index) in paths {
        let library = &roots[index];
        let counts = stores
            .entry(index)
            .or_insert_with(|| episode_store::store_index(library));
        let previous = episodes.len();
        // Only parse sidecars until this language has one page of results.
        push_episode(&state, library, id, counts, &mut episodes);
        if let Some(episode) = episodes.get_mut(previous) {
            if normalize_lang(episode.lang.as_deref().unwrap_or("")) != lang {
                episodes.pop();
            } else {
                episode.created_at_ms = Some(modified.0);
                if episodes.len() > limit {
                    break;
                }
            }
        }
    }
    let next = if episodes.len() > limit {
        episodes.truncate(limit);
        episodes
            .last()
            .map(|e| json!([e.created_at_ms, e.id]).to_string())
    } else {
        None
    };
    Ok(Json(json!({"episodes":episodes,"next":next})))
}
