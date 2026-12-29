use super::*;

/// What [`recap_for_episode`] produced.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapOutput {
    pub audio_path: PathBuf,
    /// Lemmas in reel order, one block each.
    pub words: Vec<String>,
    /// Requested words skipped because their line isn't in the sidecar.
    pub missing: Vec<RecapWord>,
    pub planned_duration_ms: i64,
    /// ffprobe of the written file; `None` when ffprobe is unavailable.
    pub actual_duration_ms: Option<i64>,
}

/// Convenience for the daemon: plan + build a reel for an episode that
/// already lives in `library_dir` (`<id>.m4a` + sidecar pair produced by
/// `condense`), writing `<id>.recap.m4a` next to it. Uses the default
/// [`REPEAT_GAP_MS`] / [`WORD_GAP_MS`] cadence.
pub fn recap_for_episode(
    library_dir: &Path,
    episode_id: &str,
    sidecar: &Sidecar,
    words: &[RecapWord],
    repeat: u32,
) -> Result<RecapOutput, RecapError> {
    if episode_id.is_empty()
        || episode_id.contains(['/', '\\'])
        || episode_id == "."
        || episode_id == ".."
    {
        return Err(RecapError::InvalidEpisodeId(episode_id.to_string()));
    }
    let condensed = library_dir.join(format!("{episode_id}.m4a"));
    if !condensed.is_file() {
        return Err(RecapError::AudioNotFound(condensed));
    }

    let plan = plan_reel(sidecar, words, repeat, REPEAT_GAP_MS, WORD_GAP_MS);
    if plan.segments.is_empty() {
        return Err(RecapError::EmptyPlan);
    }
    let out = library_dir.join(format!("{episode_id}.recap.m4a"));
    build_reel(&condensed, &plan.segments, &out)?;

    Ok(RecapOutput {
        planned_duration_ms: plan.total_duration_ms(),
        actual_duration_ms: probe_duration_ms(&out),
        audio_path: out,
        words: plan.words.into_iter().map(|w| w.lemma).collect(),
        missing: plan.missing,
    })
}
