use super::*;

/// What [`condense`] produced. `total_lines` counts the lines that made it
/// into the sidecar (lines whose audio fell entirely past the end of the
/// source file are dropped).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CondenseOutput {
    pub audio_path: PathBuf,
    pub sidecar_path: PathBuf,
    pub total_lines: usize,
    pub kept_duration_ms: i64,
    /// Source audio duration via ffprobe; `None` when ffprobe is missing or
    /// can't read the file (we then skip end-of-file clamping).
    pub source_duration_ms: Option<i64>,
}

/// The whole condense pipeline: subtitle file + audio file → `out_dir/`
/// containing `<episode_id>.m4a` and `<episode_id>.sidecar.json`.
///
/// `episode_id` is used verbatim as the output file stem and must not
/// contain path separators. The input audio may be a video container — only
/// its first audio stream is read.
///
/// `covered_ranges` is the set of media-time `(start_ms, end_ms)` regions the
/// audio actually covers. For a PARTIAL capture (the user watched only part of
/// an episode) pass `Some(ranges)` so lines outside the captured audio are
/// dropped via [`lines_in_ranges`] instead of becoming silent gaps. Pass
/// `None` when the audio spans the whole subtitle track (e.g. manual ingest)
/// to keep every line.
pub fn condense(
    subtitles_path: &Path,
    audio_path: &Path,
    out_dir: &Path,
    episode_id: &str,
    covered_ranges: Option<&[(i64, i64)]>,
) -> Result<CondenseOutput, CondenseError> {
    if episode_id.is_empty()
        || episode_id.contains(['/', '\\'])
        || episode_id == "."
        || episode_id == ".."
    {
        return Err(CondenseError::InvalidEpisodeId(episode_id.to_string()));
    }

    // Lossy UTF-8: real-world SRT files arrive in odd encodings; a few
    // replacement characters beat refusing the whole episode.
    let raw =
        fs::read(subtitles_path).map_err(|e| io_err(subtitles_path, e))?;
    let mut lines = parse_subtitles(&String::from_utf8_lossy(&raw))?;

    // Partial capture: keep only lines whose dialogue has captured audio, so
    // un-watched dialogue doesn't pad the output with silence. A capture that
    // covers no dialogue filters to zero lines and falls through to the
    // existing empty-spans (`NoSpans`) error below.
    let mut audible_coverage: Option<Vec<(i64, i64)>> = None;
    if let Some(ranges) = covered_ranges {
        // COVERAGE MUST MEAN AUDIBLE, NOT MERELY RECORDED.
        //
        // A take's covered ranges are derived from segment media times —
        // `media_start + audio_ms * rate` — which measures how much was
        // RECORDED, not whether any sound was in it. A tap that captured a
        // muted tab, or that kept running after losing the browser process,
        // records silence and still claims full coverage. Those lines then
        // survive `lines_in_ranges`, and the deliverable promises audio it
        // does not have: the founder's S02E13 listed 469 lines of which 229
        // had nothing but digital silence behind them, and half the episode
        // decoded to zeros. Re-listening sounded broken because it WAS half
        // silence, and review clips drawn from those regions played nothing
        // identifiable.
        //
        // Subtracting measured silence makes coverage mean what every caller
        // already assumes it means. Kept deliberately conservative (-60 dB,
        // 1.5 s) so only dead air qualifies — quiet dialogue must survive.
        let audible = match silent_ranges(audio_path) {
            // Unmeasurable (no ffmpeg): keep the claimed coverage. Losing real
            // audio is worse than keeping some silence.
            None => ranges.to_vec(),
            Some(silences) => subtract_ranges(ranges, &silences),
        };
        lines = lines_in_ranges(&lines, &audible, PAD_MS);
        audible_coverage = Some(audible);
    }

    let source_duration_ms = probe_duration_ms(audio_path);
    // FULL-audio deliverable: everything audibly captured is kept, with the
    // lines mapped onto it. Dialogue-only condensing moved to play time — the
    // player skips inter-line gaps on request — because cutting at capture
    // time destroyed episodic context irreversibly (takes are dropped after
    // the Drive offload).
    let spans = full_spans(audible_coverage.as_deref(), source_duration_ms);
    if spans.is_empty() {
        // Which emptiness is this? Coverage that existed before the silence
        // subtraction and vanished after it means the capture recorded nothing
        // audible — a dead tap, a muted tab — NOT a subtitle problem. Saying
        // "no usable cues" there is how an episode of silence got investigated
        // as a subtitle bug.
        let had_claimed_coverage =
            covered_ranges.is_some_and(|r| !r.is_empty());
        return Err(if had_claimed_coverage {
            CondenseError::NoAudibleAudio
        } else {
            CondenseError::NoSpans
        });
    }

    fs::create_dir_all(out_dir).map_err(|e| io_err(out_dir, e))?;
    let audio_out = out_dir.join(format!("{episode_id}.m4a"));
    condense_audio(audio_path, &spans, &audio_out)?;

    let meta = SidecarMeta {
        title: Some(episode_id.to_string()),
        source: audio_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned()),
        lang: None,
        // Caller-supplied provenance: condense only sees files, so the
        // ingest handler patches this after (as it does title/lang).
        caption_trust: None,
    };
    let sidecar =
        build_sidecar_clamped(&lines, &spans, source_duration_ms, meta)?;
    let sidecar_out = out_dir.join(format!("{episode_id}.sidecar.json"));
    let json = serde_json::to_string_pretty(&sidecar)?;
    fs::write(&sidecar_out, json).map_err(|e| io_err(&sidecar_out, e))?;

    Ok(CondenseOutput {
        audio_path: audio_out,
        sidecar_path: sidecar_out,
        total_lines: sidecar.lines.len(),
        kept_duration_ms: spans.iter().map(Span::duration_ms).sum(),
        source_duration_ms,
    })
}
