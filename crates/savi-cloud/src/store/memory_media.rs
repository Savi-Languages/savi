use super::*;

pub(super) async fn subtitle_upload_put(
    store: &InMemoryStore,
    user_id: &str,
    row: SubtitleUploadRow,
) -> anyhow::Result<()> {
    let mut inner = store.inner.lock().unwrap();
    // Same REPLACE semantics as Pg's composite-PK upsert.
    inner.subtitle_uploads.retain(|(u, r)| {
        !(u == user_id
            && r.lang == row.lang
            && r.tmdb_id == row.tmdb_id
            && r.season_number == row.season_number
            && r.episode_number == row.episode_number)
    });
    inner.subtitle_uploads.push((user_id.to_string(), row));
    Ok(())
}

pub(super) async fn subtitle_upload_get(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
    tmdb_id: i64,
    season_number: i32,
    episode_number: i32,
) -> anyhow::Result<Option<SubtitleUploadRow>> {
    let inner = store.inner.lock().unwrap();
    Ok(inner
        .subtitle_uploads
        .iter()
        .find(|(u, r)| {
            u == user_id
                && r.lang == lang
                && r.tmdb_id == tmdb_id
                && r.season_number == season_number
                && r.episode_number == episode_number
        })
        .map(|(_, r)| r.clone()))
}

pub(super) async fn simulation_put(
    store: &InMemoryStore,
    user_id: &str,
    row: ShowSimulationRow,
    genres: &[String],
    gains: &[SimGainRow],
) -> anyhow::Result<()> {
    let mut inner = store.inner.lock().unwrap();
    // Same REPLACE semantics as Pg: the unique
    // (user, lang, tmdb, media_type, season, watch_glossed) tuple evicts
    // the old row and, with it, its embedded children. Glossing is part
    // of the key — a glossed and an unglossed run are different
    // simulations, so re-running one must not disturb the other.
    // `unwrap_or(-1)` mirrors the Postgres index's
    // `COALESCE(season_number, -1)` (SV-48) — two films (both `None`)
    // must collide on rerun the same way two runs of the same season do.
    inner.simulations.retain(|(u, r, _, _)| {
        !(u == user_id
            && r.lang == row.lang
            && r.tmdb_id == row.tmdb_id
            && r.media_type == row.media_type
            && r.season_number.unwrap_or(-1) == row.season_number.unwrap_or(-1)
            && r.watch_glossed == row.watch_glossed)
    });
    let mut gains = gains.to_vec();
    gains.sort_by(|a, b| a.lemma.cmp(&b.lemma));
    inner
        .simulations
        .push((user_id.to_string(), row, genres.to_vec(), gains));
    Ok(())
}

pub(super) async fn simulations(
    store: &InMemoryStore,
    user_id: &str,
    lang: &str,
) -> anyhow::Result<Vec<(ShowSimulationRow, Vec<String>)>> {
    let inner = store.inner.lock().unwrap();
    let mut out: Vec<(ShowSimulationRow, Vec<String>)> = inner
        .simulations
        .iter()
        .filter(|(u, r, _, _)| u == user_id && r.lang == lang)
        .map(|(_, r, genres, _)| (r.clone(), genres.clone()))
        .collect();
    out.sort_by(|a, b| {
        b.0.created_at_ms
            .cmp(&a.0.created_at_ms)
            .then_with(|| a.0.id.cmp(&b.0.id))
    });
    Ok(out)
}

pub(super) async fn simulation_get(
    store: &InMemoryStore,
    user_id: &str,
    id: &str,
) -> anyhow::Result<SavedSimulation> {
    let inner = store.inner.lock().unwrap();
    Ok(inner
        .simulations
        .iter()
        .find(|(u, r, _, _)| u == user_id && r.id == id)
        .map(|(_, r, genres, gains)| {
            (r.clone(), genres.clone(), gains.clone())
        }))
}

pub(super) async fn simulation_delete(
    store: &InMemoryStore,
    user_id: &str,
    id: &str,
) -> anyhow::Result<bool> {
    let mut inner = store.inner.lock().unwrap();
    let before = inner.simulations.len();
    inner
        .simulations
        .retain(|(u, r, _, _)| !(u == user_id && r.id == id));
    Ok(inner.simulations.len() < before)
}
