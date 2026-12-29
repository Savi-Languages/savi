use super::*;

/// One take's media-time-true audio + the media ranges it carries (merged,
/// disjoint). Unlike raw segments, take audio is already placed at media time
/// (file offset == media time), so stitching needs no tempo/rate correction —
/// only atrim + adelay.
#[derive(Debug, Clone)]
pub struct TakeLayer {
    pub audio: PathBuf,
    pub covered: Vec<(i64, i64)>,
}

/// Resolve cross-take overlaps by PRIORITY ORDER (index 0 wins). A take is
/// heard only where no higher-priority take already covers that media time —
/// so passing takes earliest-first yields "first capture wins", and the
/// non-overlapping minutes of every take are always included. Reuses the M2
/// [`StitchStep`] path (rate 1.0; source offset == media offset). Pure —
/// unit-tested without ffmpeg.
pub fn plan_take_stitch(layers: &[TakeLayer]) -> Vec<StitchStep> {
    let mut steps = Vec::new();
    for (i, layer) in layers.iter().enumerate() {
        // This take's winning ranges = its coverage minus every
        // higher-priority take's coverage.
        let mut win = merge_ranges(layer.covered.clone());
        for higher in &layers[..i] {
            for &(lo, hi) in &higher.covered {
                win = subtract_interval(win, lo, hi);
                if win.is_empty() {
                    break;
                }
            }
            if win.is_empty() {
                break;
            }
        }
        for (a, b) in win {
            steps.push(StitchStep {
                input: layer.audio.clone(),
                delay_ms: a,
                // Take audio is media-true: the source offset for media time m
                // is exactly m (no playback-rate speedup to undo).
                trim_start_ms: a,
                trim_end_ms: b,
                atempo: None,
            });
        }
    }
    steps.sort_by_key(|s| s.delay_ms);
    steps
}

/// Rebuild media-time-true audio from a synced deliverable: the condensed
/// `.m4a` + its sidecar's span map (each span records where a kept stretch
/// lives in SOURCE time and where it landed in CONDENSED time). This is the
/// inverse of `condense` as far as dialogue goes — unsubtitled gaps were
/// dropped at condense time and stay dropped, which loses nothing here: the
/// result only ever feeds [`rebuild_deliverable`], which re-condenses anyway.
/// Writes `out` (encoded by extension, `.m4a` for AAC) and returns the
/// merged source-time ranges the reconstruction covers. Blocking (ffmpeg).
pub fn reconstruct_media_true(
    sidecar: &Sidecar,
    condensed_audio: &Path,
    out: &Path,
) -> Result<Vec<(i64, i64)>, CaptureError> {
    let mut steps = Vec::new();
    let mut covered = Vec::new();
    for span in &sidecar.spans {
        let len = span.source_end_ms - span.source_start_ms;
        if len <= 0 {
            continue;
        }
        steps.push(StitchStep {
            input: condensed_audio.to_path_buf(),
            delay_ms: span.source_start_ms,
            trim_start_ms: span.condensed_start_ms,
            trim_end_ms: span.condensed_start_ms + len,
            atempo: None,
        });
        covered.push((span.source_start_ms, span.source_end_ms));
    }
    if steps.is_empty() {
        return Err(CaptureError::NoSegments);
    }
    steps.sort_by_key(|s| s.delay_ms);
    stitch_to_wav(&steps, out)?;
    Ok(merge_ranges(covered))
}

// ── On-disk records ──────────────────────────────────────────────────────
