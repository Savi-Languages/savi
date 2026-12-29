use super::*;

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSummary {
    pub id: String,
    pub title: Option<String>,
    pub lang: Option<String>,
    pub line_count: usize,
    pub duration_ms: i64,
    /// Number of captures (takes) folded into this episode. 1 for
    /// legacy/ingested episodes with no take store; >1 means the takes
    /// dashboard has choices to offer.
    pub take_count: usize,
    /// The durable capture identity (`null` for legacy/ingested episodes with
    /// no take store). The library `id` is a recyclable path; this is stable
    /// per real-world episode, so the client dedups local vs Drive episodes on
    /// it instead of on the path (a reclaimed path must not hide a distinct
    /// synced episode).
    pub capture_id: Option<String>,
    /// The show name VERBATIM as captured ("Go! Live Your Way") — the id's
    /// folder component is its sanitized shadow. `null` for legacy/ingested
    /// episodes; clients fall back to the id folder for display.
    pub show: Option<String>,
    /// The show's STABLE platform id ("netflix:80209013"). Display names
    /// drift with the profile's UI language; clients group the library by
    /// this, falling back to the (sanitized) show folder where absent.
    pub show_id: Option<String>,
    /// When this episode's deliverable was last written, from the sidecar's
    /// mtime (`null` if unreadable). The library had NO timestamp at all
    /// before SV-22, so "newest first" was impossible.
    ///
    /// Deliberately the sidecar mtime rather than the newest take's
    /// `created_at_ms`: takes live in separate per-take files, so reading them
    /// would turn one listing into an extra file read per take. The rebuild
    /// time tracks capture recency closely enough to sort by.
    pub created_at_ms: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EpisodeSelection {
    pub(super) id: Option<String>,
    pub(super) capture_id: Option<String>,
}

pub(super) async fn list_episodes(
    State(state): State<Arc<AppState>>,
    Query(selection): Query<EpisodeSelection>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let mut episodes = Vec::new();
    for library in &library_sources::roots(&state.config.library_dir) {
        // takeCount + captureId per deliverable path, scanned once from the
        // stores.
        let counts = episode_store::store_index(library);
        if selection.id.is_some() || selection.capture_id.is_some() {
            if let Some(id) = &selection.id {
                push_episode(
                    &state,
                    library,
                    id.clone(),
                    &counts,
                    &mut episodes,
                );
            }
            if let Some(capture) = &selection.capture_id {
                for (id, meta) in &counts {
                    if &meta.capture_id == capture {
                        push_episode(
                            &state,
                            library,
                            id.clone(),
                            &counts,
                            &mut episodes,
                        );
                    }
                }
            }
            continue;
        }
        let result = recent_episodes::visit_sidecars(library, |id, _| {
            push_episode(&state, library, id, &counts, &mut episodes);
        });
        if let Err(error) = result {
            if library == &state.config.library_dir {
                return Err(ApiError::internal(format!(
                    "library dir: {error}"
                )));
            }
        }
    }
    episodes.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(Json(serde_json::json!({ "episodes": episodes })))
}

/// Load `id`'s sidecar and append its summary; silently skip ids that don't
/// pass `valid_id` or whose sidecar is missing/corrupt (keeps a bad file from
/// breaking the whole listing).
pub(super) fn push_episode(
    state: &AppState,
    library: &std::path::Path,
    id: String,
    stores: &std::collections::HashMap<String, episode_store::StoreMeta>,
    episodes: &mut Vec<EpisodeSummary>,
) {
    if !valid_id(&id)
        || episodes.iter().any(|e| e.id == id)
        || state.read_library_root(&id) != library
    {
        return;
    }
    let path = library.join(format!("{id}.sidecar.json"));
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return;
    };
    let Ok(sidecar) = serde_json::from_str::<Sidecar>(&raw) else {
        return;
    };
    // No store entry → legacy/ingested single-file episode → one take, no id.
    let meta = stores.get(&id);
    let take_count = meta.map(|m| m.take_count).unwrap_or(1).max(1);
    let capture_id = meta.map(|m| m.capture_id.clone());
    // Show identity: the store is authoritative; a store-less episode (e.g.
    // restored from cloud sync after its takes were deleted) falls back to
    // what `rebuild_deliverable` stamped into its sidecar, so it still groups
    // with its show after a display-name change.
    let show = meta
        .and_then(|m| m.show.clone())
        .or_else(|| sidecar.show.clone());
    let show_id = meta
        .and_then(|m| m.show_id.clone())
        .or_else(|| sidecar.show_id.clone());
    let created_at_ms = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64);
    episodes.push(EpisodeSummary {
        title: sidecar.title.clone(),
        lang: sidecar.lang.clone(),
        line_count: sidecar.lines.len(),
        duration_ms: sidecar.lines.last().map(|l| l.end_ms).unwrap_or(0),
        take_count,
        capture_id,
        show,
        show_id,
        created_at_ms,
        id,
    });
}
