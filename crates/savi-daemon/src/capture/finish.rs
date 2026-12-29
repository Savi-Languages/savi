use super::*;

/// Bounded user-facing explanation. Raw tool output belongs in the failure
/// marker and daemon log, never in a native dialog or browser error toast.
pub fn finish_failure_message(error: &CaptureError) -> String {
    let reason = match error {
        CaptureError::Ffmpeg { .. }
        | CaptureError::Condense(crate::condense::CondenseError::Ffmpeg {
            ..
        }) => "Savi couldn't combine the recorded audio.",
        CaptureError::Condense(
            crate::condense::CondenseError::NoAudibleAudio,
        ) => {
            "No audible audio was captured. Check recording permission and \
             that \
                 the browser isn't muted."
        }
        CaptureError::Io(_) => {
            "Savi couldn't write the recording. Check free \
             disk space and library access."
        }
        CaptureError::NoSubtitles => "The recording is missing its subtitles.",
        _ => "Savi couldn't finish processing this recording.",
    };
    format!(
        "{reason} The recording files have been kept, but this recording \
         isn't in your library yet. Reopen the episode and record again to \
         retry. Technical details: finish-failed.txt in the recording folder, \
         or the Savi daemon log."
    )
}

// ── On-disk manifest (persistence + restart recovery) ───────────────────────

/// A terminal failure leaves a diagnostic and suppresses automatic retries
/// for that manifest generation. A successful start rearms recovery.
pub const FINISH_FAILED_MARKER: &str = "finish-failed.txt";

const FAILED_GENERATION_PREFIX: &str = "Capture manifest generation: ";

pub(super) fn manifest_finish_failed(dir: &Path, generation: u32) -> bool {
    let path = dir.join(FINISH_FAILED_MARKER);
    let Ok(note) = std::fs::read_to_string(&path) else {
        return path.exists();
    };
    match note
        .lines()
        .next()
        .and_then(|line| line.strip_prefix(FAILED_GENERATION_PREFIX))
    {
        Some(saved) => saved.parse::<u32>() == Ok(generation),
        None => true, // Older daemons wrote an unversioned marker.
    }
}

pub(crate) fn record_finish_failure(
    manager: &CaptureManager,
    capture_id: &str,
    generation: u32,
    why: &str,
) {
    let lifecycle = lifecycle_lock(capture_id);
    let _guard = lifecycle.lock().unwrap();
    if manager.is_active(capture_id) {
        return;
    }
    let dir = manager.root().join(capture_id);
    let Ok(raw) = std::fs::read_to_string(dir.join(Manifest::FILE)) else {
        return;
    };
    let Ok(manifest) = serde_json::from_str::<Manifest>(&raw) else {
        return;
    };
    // The replacement may have started and been claimed for finish already.
    // Check the durable generation even when there is no in-memory session.
    if manifest.segment_generation != generation {
        return;
    }
    write_finish_failure(&dir, generation, why);
}

pub(super) fn write_finish_failure(dir: &Path, generation: u32, why: &str) {
    let note = format!(
        "{FAILED_GENERATION_PREFIX}{generation}\n\n\
         This capture could not be written to the library:\n\n{why}\n\n\
         Savi will not retry on its own. Watching the episode again resumes \
         this folder and tries once more. Deleting the folder is safe if the \
         recording is not worth keeping.\n",
    );
    let _ = std::fs::write(dir.join(FINISH_FAILED_MARKER), note);
}

/// The last finish releases its permit under the capture lifecycle lock.
/// Only a successful finish for the manifest still on disk may delete it.
pub(crate) fn complete_finish(
    manager: &CaptureManager,
    capture_id: &str,
    permit: crate::episode_store::PendingFinish,
    success: Option<u32>,
) {
    let lifecycle = lifecycle_lock(capture_id);
    let _guard = lifecycle.lock().unwrap();
    let Some(generation) = permit.complete(success) else {
        return;
    };
    if manager.is_active(capture_id) {
        return;
    }
    let dir = manager.root().join(capture_id);
    let Ok(raw) = std::fs::read_to_string(dir.join(Manifest::FILE)) else {
        return;
    };
    let Ok(manifest) = serde_json::from_str::<Manifest>(&raw) else {
        return;
    };
    if manifest.segment_generation != generation
        || manifest_finish_failed(&dir, generation)
    {
        return;
    }
    if let Err(e) = std::fs::remove_dir_all(&dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            eprintln!(
                "savi: could not remove finished capture dir {}: {e}",
                dir.display()
            );
        }
    }
}

pub(crate) fn finish_session_serialized(
    session: CaptureSession,
    library_dir: &Path,
) -> Result<FinishOutput, CaptureError> {
    let lock = crate::episode_store::store_lock(&session.capture_id);
    let result = {
        let _serialized = lock.lock();
        finish_session(session, library_dir)
    };
    // Never acquire a sibling episode's lock while this episode is held. Two
    // same-show finishes otherwise take A->B and B->A while propagating their
    // display names and deadlock permanently.
    if let Ok(output) = &result {
        if let (Some(show_id), Some(show)) =
            (output.show_id.as_deref(), output.show.as_deref())
        {
            crate::episode_store::EpisodeStore::refresh_show_name(
                library_dir,
                show_id,
                show,
            );
        }
    }
    result
}

pub struct FinishOutput {
    pub condense: crate::condense::CondenseOutput,
    pub segments_stitched: usize,
    /// Relative library id of the finished episode: `<safeShow>/<safeEpisode>`
    /// (the new per-show layout). This is what the library API addresses the
    /// episode by, and what `post_capture_finish` reports as `episodeId`.
    pub library_id: String,
    /// Milliseconds of the episode timeline THIS session's segments covered —
    /// how much was actually watched-and-taped, before condensing. What
    /// [`suspicious_condense`] measures the kept audio against.
    pub covered_ms: i64,
    pub(super) show_id: Option<String>,
    pub(super) show: Option<String>,
}

/// The sanity check a 42 KB "episode" sailed straight past: a session that
/// taped 24 minutes condensed to 3.45 audible seconds (a mid-capture dead
/// tap), and the pipeline shipped it to the library — and then to the cloud —
/// without a word. `Some(message)` when the kept audio is absurdly small for
/// what was watched; the caller logs it loudly and stamps it on the finish
/// response, but the deliverable still ships (the check must never turn a
/// partial save into no save).
pub fn suspicious_condense(
    covered_ms: i64,
    kept_ms: i64,
    total_lines: usize,
) -> Option<String> {
    /// Below this much coverage the watch was a taste, not an episode — every
    /// outcome is plausible and the ratio test would only produce noise.
    const MIN_COVERED_MS: i64 = 5 * 60_000;
    /// A real episode keeps roughly a third to two-thirds of its runtime as
    /// dialogue. One twentieth is not an editorial outcome; it is a capture
    /// that mostly recorded nothing.
    const MIN_KEPT_FRACTION: f64 = 0.05;

    if covered_ms < MIN_COVERED_MS {
        return None;
    }
    let fraction = kept_ms as f64 / covered_ms as f64;
    if total_lines == 0 || fraction < MIN_KEPT_FRACTION {
        Some(format!(
            "condensed {:.1}s ({} lines) out of {:.1} minutes watched — the \
             recording was \
             probably silent for most of the session",
            kept_ms as f64 / 1000.0,
            total_lines,
            covered_ms as f64 / 60_000.0,
        ))
    } else {
        None
    }
}

/// Stitch this session into one media-time-true **take**, append it to the
/// durable per-episode store, and rebuild the condensed deliverable from all
/// enabled takes. Blocking — call via `spawn_blocking`.
///
/// Finishing no longer overwrites the episode: the same episode id appends a
/// new take (this watch session's audio + the media ranges it covers) to
/// `<library>/.episodes/<captureId>/`, then [`rebuild_deliverable`] re-cuts
/// `<library>/<safeShow>/<safeEpisode>.m4a` + `.sidecar.json` from the current
/// selection (first take wins overlaps by default). The caller manages the
/// capture working directory and any other finishes still using it.
pub fn finish_session(
    session: CaptureSession,
    library_dir: &Path,
) -> Result<FinishOutput, CaptureError> {
    use crate::episode_store::{now_ms, rebuild_deliverable, EpisodeStore};

    let (content, format) = session
        .subtitles
        .as_ref()
        .ok_or(CaptureError::NoSubtitles)?;
    let (content, format) = (content.clone(), format.clone());
    if session.segments.is_empty() {
        return Err(CaptureError::NoSegments);
    }

    // Measure each segment's audio length (needed for last-take-wins overlap
    // resolution WITHIN this session). A segment that can't be measured is
    // skipped rather than failing the whole episode — but the two ways that
    // happens are told apart, because they mean different things:
    //
    //   MISSING — the manifest names a file that isn't on disk. Until
    //   `begin_local_segment` started creating the file alongside the entry,
    //   this was the ordinary aftermath of a daemon restart mid-capture:
    //   segments announced but never written by the tap that died. ffmpeg on a
    //   nonexistent path is exit 254, and the old message blamed ffmpeg.
    //
    //   UNREADABLE — the file exists but ffmpeg can't get a duration from it: a
    //   header-only stump from a tap killed before its first flush, or a
    //   zero-length recording. Rare, and genuinely nothing to keep.
    let mut timed = Vec::new();
    let (mut missing, mut unreadable) = (0usize, 0usize);
    let mut silent = 0usize;
    for meta in &session.segments {
        // EMPTY is not UNREADABLE, and calling it so costs hours.
        //
        // Announcing a segment reserves its path with a zero-byte file (see
        // `announce_segment`), and the engine only writes a header once the
        // FIRST audio chunk arrives. So a still-empty file does not mean the
        // recording was damaged — it means the tap never delivered a sample,
        // and the question to ask is about the tap, not the file. Asked
        // anyway, ffmpeg answers "Invalid data found when processing input"
        // (-1094995529), which reads exactly like corruption and sends the
        // reader off to audit the wav writer. It happened.
        //
        // 44 bytes is the header alone: a writer that was created and never
        // fed. Same conclusion, same message.
        let size = std::fs::metadata(&meta.path).map(|m| m.len()).unwrap_or(0);
        if meta.path.exists() && size <= crate::capture_audio::WAV_HEADER_BYTES
        {
            silent += 1;
            eprintln!(
                "savi: segment {} is EMPTY ({size} bytes) — the tap delivered \
                 no audio for it; \
                 skipping. This is a CAPTURE problem, not a file problem: \
                  check that the tap \
                 matched the browser (the start line names the source app it \
                  found).",
                meta.segment_id,
            );
            continue;
        }
        if !meta.path.exists() {
            missing += 1;
            eprintln!(
                "savi: segment {} is MISSING on disk ({}) — announced but \
                 never \
                     written; skipping",
                meta.segment_id,
                meta.path.display()
            );
            continue;
        }
        match measure_audio_ms(&meta.path) {
            Ok(ms) if ms > 0 => timed.push(TimedSegment {
                meta: meta.clone(),
                audio_ms: ms,
            }),
            Ok(_) => {
                unreadable += 1;
                eprintln!(
                    "savi: segment {} has zero duration, skipping",
                    meta.segment_id
                );
            }
            Err(e) => {
                unreadable += 1;
                eprintln!(
                    "savi: could not measure segment {}: {e} — skipping",
                    meta.segment_id
                );
            }
        }
    }
    if timed.is_empty() {
        // Announced segments, none usable: say so loudly upstream rather than
        // finishing transcript-only as if recording had been off.
        return Err(CaptureError::AllSegmentsLost {
            announced: session.segments.len(),
            missing,
            unreadable,
            silent,
        });
    }

    // Append the take to the durable episode store (keyed by the STABLE
    // episode id, so a re-watch resumes the same store), then rebuild the
    // condensed deliverable from every enabled take.
    //
    // Everything from here down is ONE read-modify-write of the store, and it
    // is held under the store's lock because a second finish of the same
    // episode is routine, not exotic: the extension's service worker gets torn
    // down, restarts, finds its session gone, resumes this same working
    // directory and finishes again — while this finish is still condensing.
    // Without the lock the two interleave and one of the takes is dropped from
    // `take_order`, orphaning its audio. See `episode_store::store_lock`.
    let lock = crate::episode_store::store_lock(&session.capture_id);
    let (output, library_id, steps, covered_ms) = {
        let _serialized = lock.lock();
        let steps = plan_stitch(&timed)?;
        let take_audio = session.dir.join("take.m4a");
        stitch_to_wav(&steps, &take_audio)?;
        let covered = merge_ranges(
            timed
                .iter()
                .map(|s| (s.media_start(), s.media_end()))
                .collect(),
        );
        let covered_ms: i64 =
            covered.iter().map(|(start, end)| end - start).sum();
        let newer_format =
            lock.newer_capture_subtitle_format(session.segment_generation);
        let subtitle_format = newer_format.as_deref().unwrap_or(&format);
        let mut store = EpisodeStore::open_or_create(
            library_dir,
            &session.episode_id,
            &session.capture_id,
            session.show.clone(),
            session.show_id.clone(),
            session.title.clone(),
            session.lang.clone(),
            subtitle_format,
        )?;
        store.add_captured_take(
            &take_audio,
            covered,
            now_ms(),
            session.sync_owner.as_deref(),
        )?;
        if newer_format.is_none() {
            store.publish_subtitles(&content, &format)?;
            lock.note_capture_subtitles(session.segment_generation, &format);
        }
        let output = rebuild_deliverable(&store, library_dir)?;
        (output, store.library_id().to_string(), steps, covered_ms)
    };
    // Distinct segments that contributed at least one clip to THIS take (a
    // fully-replaced take contributes none; a split take still counts once).
    let segments_stitched = steps
        .iter()
        .map(|s| &s.input)
        .collect::<std::collections::HashSet<_>>()
        .len();
    Ok(FinishOutput {
        condense: output,
        segments_stitched,
        library_id,
        covered_ms,
        show_id: session.show_id,
        show: session.show,
    })
}
