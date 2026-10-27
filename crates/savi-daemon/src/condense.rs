//! Subtitle-driven audio condensing: keep only the dialogue.
//!
//! The Milestone-1 listening loop turns a watched episode into a
//! dialogue-only audio file for passive re-listening. Subtitle timestamps
//! drive everything — no ASR is needed when the source audio is
//! timeline-true to media time:
//!
//! 1. Parse SRT/WebVTT/TTML into [`SubtitleLine`]s (savi-core, std-only).
//! 2. Pad each line by [`PAD_MS`] on both sides, then merge windows whose
//!    gap is below [`JOIN_GAP_MS`] into keep-[`Span`]s (the
//!    shuku/subs2cia recipe).
//! 3. Cut and concatenate the spans with ffmpeg into an `.m4a`.
//! 4. Emit a [`Sidecar`] JSON that remaps every kept line to its offset in
//!    the condensed timeline — subtitle timing survives the cut, which is
//!    what lets the phone player highlight lines and count per-lemma
//!    ear-time without any forced alignment.
//!
//! ffmpeg/ffprobe are invoked from `PATH` (the desktop shell will ship them
//! as sidecar binaries and prepend them to the child's PATH). This module
//! stays UI-free and Tauri-free like the rest of `savi-core`.

use std::fs;
use std::path::{Path, PathBuf};
// Still the type in these signatures; the SPAWNS go through `crate::proc`.
use std::process::Command;

/// Padding added before and after every subtitle line, so condensed audio
/// keeps a breath of context and cuts don't clip speech onsets.
pub const PAD_MS: i64 = 250;

/// Padded windows closer than this are merged into one span. Below ~1.2s the
/// cut is more jarring than the silence it saves (per shuku/subs2cia).
pub const JOIN_GAP_MS: i64 = 1200;

/// Above this many spans, one `filter_complex` invocation risks hitting
/// command-length and filter-graph limits, so we condense in batches and
/// stitch the batch files with the concat demuxer.
const SPANS_PER_BATCH: usize = 100;

/// Re-exported from savi-core (SV-30 moved the parser there so the cloud's
/// show-selector can parse subtitles too); daemon call sites are unchanged.
pub use savi_core::subtitle::SubtitleLine;

/// A source-timeline region of audio to keep, in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Span {
    pub start_ms: i64,
    pub end_ms: i64,
}

impl Span {
    pub fn duration_ms(&self) -> i64 {
        self.end_ms - self.start_ms
    }
}

/// Episode metadata stamped into the sidecar. All optional — the daemon
/// fills in what it knows at ingest time.
#[derive(Debug, Clone, Default)]
pub struct SidecarMeta {
    pub title: Option<String>,
    pub source: Option<String>,
    pub lang: Option<String>,
    /// How much to trust this episode's transcript text — see
    /// [`crate::youtube::CaptionTrust`]. Held as a string because the sidecar
    /// is a wire format (like `lang`) and the tiers will grow to cover
    /// non-YouTube provenance such as Whisper output.
    pub caption_trust: Option<String>,
}

/// The offset-remap sidecar shipped next to the condensed `.m4a`. It is the
/// bridge between the condensed timeline (what the player hears) and the
/// source timeline (where each line lives in the original episode).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sidecar {
    pub title: Option<String>,
    pub source: Option<String>,
    pub lang: Option<String>,
    /// The show's verbatim display name + STABLE platform id, stamped by
    /// `rebuild_deliverable` from the episode store. They travel WITH the
    /// deliverable (upload → restore), so an episode whose take store is gone
    /// still groups with its show instead of splitting off on a name change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_id: Option<String>,
    /// Transcript provenance (`"human"`, `"auto"`, …). `default` + skip keeps
    /// every sidecar written before this field existed readable, and keeps it
    /// out of the JSON for episodes whose provenance we don't know.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption_trust: Option<String>,
    pub spans: Vec<SidecarSpan>,
    pub lines: Vec<SidecarLine>,
}

/// One kept span: where it came from and where it landed.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarSpan {
    pub source_start_ms: i64,
    pub source_end_ms: i64,
    pub condensed_start_ms: i64,
}

/// One kept subtitle line remapped into the condensed timeline.
/// `start_ms`/`end_ms` are the line's padded window in CONDENSED time (what
/// the player highlights against); `source_start_ms` is the line's original
/// unpadded start in SOURCE time (provenance — e.g. cutting a video clip
/// from the original episode later).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarLine {
    pub index: usize,
    pub text: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub source_start_ms: i64,
}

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

#[derive(Debug, thiserror::Error)]
pub enum CondenseError {
    #[error("failed to read/write {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("subtitle parse error: {0}")]
    Parse(String),
    #[error(
        "no dialogue spans to keep: the subtitle file produced no usable cues"
    )]
    NoSpans,
    /// Distinct from [`NoSpans`] on purpose. Both end with an empty span list,
    /// but the causes have nothing in common and neither does the remedy — and
    /// `NoSpans`' wording sent a real investigation to the subtitle file while
    /// the actual fault was a tap recording digital silence for a whole
    /// episode. If the audio is dead, say the audio is dead.
    #[error(
        "nothing audible was captured: the recording contains only silence, so \
         there is no \
         audio to keep (check System Settings → Privacy & Security → Screen & \
          System Audio \
         Recording, and that the tab is not muted)"
    )]
    NoAudibleAudio,
    #[error(
        "invalid episode id {0:?}: must be a plain file stem (no path \
         separators)"
    )]
    InvalidEpisodeId(String),
    #[error(
        "ffmpeg not found on PATH. Install it (e.g. `brew install ffmpeg`)"
    )]
    FfmpegNotFound,
    #[error("failed to launch ffmpeg: {0}")]
    FfmpegSpawn(#[source] std::io::Error),
    #[error("ffmpeg exited with status {status}: {stderr}")]
    Ffmpeg { status: i32, stderr: String },
    #[error(
        "subtitle line {index} falls outside every span: lines and spans must \
         come from the same merge_spans call"
    )]
    LineOutsideSpans { index: usize },
    #[error("failed to serialize sidecar: {0}")]
    Json(#[from] serde_json::Error),
}

impl From<savi_core::subtitle::SubtitleError> for CondenseError {
    fn from(e: savi_core::subtitle::SubtitleError) -> Self {
        let savi_core::subtitle::SubtitleError::Parse(msg) = e;
        CondenseError::Parse(msg)
    }
}

// ── Subtitle parsing ─────────────────────────────────────────────────────

/// Parse SRT or WebVTT text (savi-core's tolerant parser), with the error
/// mapped into [`CondenseError::Parse`] so existing call sites and matches
/// are unchanged.
pub fn parse_subtitles(text: &str) -> Result<Vec<SubtitleLine>, CondenseError> {
    Ok(savi_core::subtitle::parse_subtitles(text)?)
}

// ── Span merging ─────────────────────────────────────────────────────────

/// Pure function: subtitle lines → keep-spans on the source timeline.
///
/// Each line is padded by [`PAD_MS`] on both sides (clamped at 0 and, when
/// known, at `total_duration_ms`), then windows whose gap is `<`
/// [`JOIN_GAP_MS`] are merged. Lines whose padded window is empty after
/// clamping (entirely past the end of the audio) are dropped.
pub fn merge_spans(
    lines: &[SubtitleLine],
    total_duration_ms: Option<i64>,
) -> Vec<Span> {
    let mut windows: Vec<(i64, i64)> = lines
        .iter()
        .filter_map(|l| padded_window(l, total_duration_ms))
        .collect();
    windows.sort_unstable();

    let mut spans: Vec<Span> = Vec::new();
    for (start_ms, end_ms) in windows {
        match spans.last_mut() {
            Some(last) if start_ms - last.end_ms < JOIN_GAP_MS => {
                // Overlapping windows (simultaneous cues) have a negative
                // gap and fold in here too; max() keeps contained windows
                // from shrinking the span.
                last.end_ms = last.end_ms.max(end_ms);
            }
            _ => spans.push(Span { start_ms, end_ms }),
        }
    }
    spans
}

/// A line's padded, clamped keep-window on the source timeline. `None` when
/// the window is empty after clamping (the line's audio lies entirely past
/// the end of the source file). Shared by [`merge_spans`] and
/// [`build_sidecar`] so the two can never disagree about a line's window.
fn padded_window(
    line: &SubtitleLine,
    total_duration_ms: Option<i64>,
) -> Option<(i64, i64)> {
    let start = (line.start_ms - PAD_MS).max(0);
    let mut end = line.end_ms + PAD_MS;
    if let Some(total) = total_duration_ms {
        end = end.min(total);
    }
    (end > start).then_some((start, end))
}

// ── Covered-range filtering (partial captures) ───────────────────────────

/// Below this level counts as silence. Deliberately near digital zero: the
/// failure this guards against records EXACT zeros (a muted tab, a tap that
/// lost its process), and a lenient threshold would start discarding quietly
/// delivered real dialogue.
const SILENCE_DB: i32 = -60;
/// Ignore silences shorter than this. Pauses inside natural speech are common
/// and must not fragment a line's coverage; only dead air matters here.
const SILENCE_MIN_S: f64 = 1.5;

/// Media-time ranges of `audio_path` that are effectively silent.
///
/// `None` when ffmpeg could not be asked — the caller then keeps whatever
/// coverage it had, because losing audio is worse than keeping silence.
pub fn silent_ranges(audio_path: &Path) -> Option<Vec<(i64, i64)>> {
    let mut cmd = crate::proc::tool("ffmpeg");
    cmd.args(["-hide_banner", "-nostdin", "-i"])
        .arg(audio_path)
        .args([
            "-af",
            &format!("silencedetect=noise={SILENCE_DB}dB:d={SILENCE_MIN_S}"),
            "-f",
            "null",
            "-",
        ]);
    let out = cmd.output().ok()?;
    Some(parse_silencedetect(&String::from_utf8_lossy(&out.stderr)))
}

/// Pull `(start_ms, end_ms)` pairs out of ffmpeg's `silencedetect` output.
///
/// A trailing `silence_start` with no matching `silence_end` means the file
/// ends in silence; it is closed by the caller's clamp rather than dropped,
/// since a silent tail is exactly the partial-capture case.
pub fn parse_silencedetect(stderr: &str) -> Vec<(i64, i64)> {
    let mut out: Vec<(i64, i64)> = Vec::new();
    let mut open: Option<i64> = None;
    for line in stderr.lines() {
        if let Some(rest) = line.split("silence_start:").nth(1) {
            if let Ok(sec) =
                rest.split_whitespace().next().unwrap_or("").parse::<f64>()
            {
                open = Some((sec * 1000.0).round() as i64);
            }
        } else if let Some(rest) = line.split("silence_end:").nth(1) {
            if let Ok(sec) =
                rest.split_whitespace().next().unwrap_or("").parse::<f64>()
            {
                if let Some(start) = open.take() {
                    out.push((start, (sec * 1000.0).round() as i64));
                }
            }
        }
    }
    if let Some(start) = open {
        out.push((start, i64::MAX));
    }
    out
}

/// `ranges` minus `holes` — both half-open, both assumed sorted-mergeable.
pub fn subtract_ranges(
    ranges: &[(i64, i64)],
    holes: &[(i64, i64)],
) -> Vec<(i64, i64)> {
    let mut out = Vec::new();
    for &(start, end) in ranges {
        let mut cursor = start;
        for &(hole_start, hole_end) in holes {
            if hole_end <= cursor || hole_start >= end {
                continue;
            }
            if hole_start > cursor {
                out.push((cursor, hole_start.min(end)));
            }
            cursor = cursor.max(hole_end);
            if cursor >= end {
                break;
            }
        }
        if cursor < end {
            out.push((cursor, end));
        }
    }
    out.into_iter().filter(|(a, b)| b > a).collect()
}

/// Keep only the subtitle lines whose dialogue actually has captured audio.
///
/// A partial capture (the user watched part of an episode) covers only some
/// media-time `ranges`; subtitle lines outside those ranges have no audio and
/// would otherwise become silent gaps in the condensed output. A line is kept
/// when its `[start_ms, end_ms]` window, expanded by `pad_ms` on each side,
/// overlaps ANY range — i.e.
/// `line.start_ms - pad_ms < range_end && line.end_ms + pad_ms > range_start`.
/// The `pad_ms` slack mirrors [`PAD_MS`] so a line whose padded audio window
/// just reaches into a covered range is kept (it lines up with the span the
/// audio actually carries). Pure — no ffmpeg, returns lines in input order.
pub fn lines_in_ranges(
    lines: &[SubtitleLine],
    ranges: &[(i64, i64)],
    pad_ms: i64,
) -> Vec<SubtitleLine> {
    lines
        .iter()
        .filter(|line| {
            ranges.iter().any(|&(range_start, range_end)| {
                line.start_ms - pad_ms < range_end
                    && line.end_ms + pad_ms > range_start
            })
        })
        .cloned()
        .collect()
}

// ── Sidecar (offset remap) ───────────────────────────────────────────────

/// Remap every kept line into the condensed timeline.
///
/// A span's condensed start is the sum of the durations of the spans before
/// it; a line's condensed start is
/// `span_condensed_start + (line_start_padded_clamped - span_source_start)`
/// (its condensed end mirrors this with the padded end). Pass the same
/// `lines`, `spans`, and `total_duration_ms` that produced the spans via
/// [`merge_spans`] — a line that lands outside every span is a contract
/// violation and returns [`CondenseError::LineOutsideSpans`].
/// Spans for the FULL-audio deliverable: the audible captured coverage
/// verbatim, clamped into the real audio — NOT line windows.
///
/// Condensing to dialogue-only is a play-time choice now (the player skips
/// inter-line gaps when the user asks): cutting the connective audio at
/// capture time destroyed scene/music context that anchors episodic recall,
/// and — because takes are dropped after the Drive offload — did so
/// irreversibly. `None` coverage (the manual-ingest path) means the whole
/// file is the capture.
pub fn full_spans(
    audible: Option<&[(i64, i64)]>,
    total_duration_ms: Option<i64>,
) -> Vec<Span> {
    match audible {
        Some(ranges) => {
            let mut spans: Vec<Span> = ranges
                .iter()
                .map(|&(start, end)| Span {
                    start_ms: start.max(0),
                    end_ms: match total_duration_ms {
                        Some(total) => end.min(total),
                        None => end,
                    },
                })
                .filter(|s| s.end_ms > s.start_ms)
                .collect();
            spans.sort_by_key(|s| s.start_ms);
            // Merge touching/overlapping neighbours so the cut list is minimal.
            let mut merged: Vec<Span> = Vec::with_capacity(spans.len());
            for span in spans {
                match merged.last_mut() {
                    Some(last) if span.start_ms <= last.end_ms => {
                        last.end_ms = last.end_ms.max(span.end_ms);
                    }
                    _ => merged.push(span),
                }
            }
            merged
        }
        None => match total_duration_ms {
            Some(total) if total > 0 => vec![Span {
                start_ms: 0,
                end_ms: total,
            }],
            _ => Vec::new(),
        },
    }
}

/// [`build_sidecar`], but a line whose padded window leans over a span edge
/// is CLAMPED into its best-overlapping span instead of failing the rebuild.
///
/// Needed by full-audio spans: `lines_in_ranges` deliberately keeps a line
/// sitting up to [`PAD_MS`] outside the audible coverage (most of its audio
/// exists), so its padded window can poke past the span boundary. Under
/// dialogue-driven spans that was impossible by construction, and the strict
/// error stays load-bearing there.
pub fn build_sidecar_clamped(
    lines: &[SubtitleLine],
    spans: &[Span],
    total_duration_ms: Option<i64>,
    meta: SidecarMeta,
) -> Result<Sidecar, CondenseError> {
    let mut condensed_starts = Vec::with_capacity(spans.len());
    let mut acc = 0i64;
    for span in spans {
        condensed_starts.push(acc);
        acc += span.duration_ms();
    }

    let mut sidecar_lines = Vec::with_capacity(lines.len());
    for line in lines {
        let Some((padded_start, padded_end)) =
            padded_window(line, total_duration_ms)
        else {
            continue;
        };
        // Best-overlapping span; a line with no overlap at all was simply not
        // captured and is dropped from the listing.
        let best = spans
            .iter()
            .enumerate()
            .map(|(i, s)| {
                (i, (padded_end.min(s.end_ms) - padded_start.max(s.start_ms)))
            })
            .filter(|&(_, overlap)| overlap > 0)
            .max_by_key(|&(_, overlap)| overlap);
        let Some((span_idx, _)) = best else { continue };
        let span = &spans[span_idx];
        let condensed_start = condensed_starts[span_idx];
        let start = padded_start.max(span.start_ms);
        let end = padded_end.min(span.end_ms);
        sidecar_lines.push(SidecarLine {
            index: line.index,
            text: line.text.clone(),
            start_ms: condensed_start + (start - span.start_ms),
            end_ms: condensed_start + (end - span.start_ms),
            source_start_ms: line.start_ms,
        });
    }

    let sidecar_spans = spans
        .iter()
        .zip(&condensed_starts)
        .map(|(span, &condensed_start_ms)| SidecarSpan {
            source_start_ms: span.start_ms,
            source_end_ms: span.end_ms,
            condensed_start_ms,
        })
        .collect();

    Ok(Sidecar {
        title: meta.title,
        source: meta.source,
        lang: meta.lang,
        caption_trust: meta.caption_trust,
        show: None,
        show_id: None,
        spans: sidecar_spans,
        lines: sidecar_lines,
    })
}

pub fn build_sidecar(
    lines: &[SubtitleLine],
    spans: &[Span],
    total_duration_ms: Option<i64>,
    meta: SidecarMeta,
) -> Result<Sidecar, CondenseError> {
    // Each span starts where the previous span's audio ended.
    let mut condensed_starts = Vec::with_capacity(spans.len());
    let mut acc = 0i64;
    for span in spans {
        condensed_starts.push(acc);
        acc += span.duration_ms();
    }

    let mut sidecar_lines = Vec::with_capacity(lines.len());
    for line in lines {
        let Some((padded_start, padded_end)) =
            padded_window(line, total_duration_ms)
        else {
            continue; // dropped by merge_spans too — no audio for it
        };
        let span_idx = spans
            .iter()
            .position(|s| padded_start >= s.start_ms && padded_end <= s.end_ms)
            .ok_or(CondenseError::LineOutsideSpans { index: line.index })?;
        let span = &spans[span_idx];
        let condensed_start = condensed_starts[span_idx];
        sidecar_lines.push(SidecarLine {
            index: line.index,
            text: line.text.clone(),
            start_ms: condensed_start + (padded_start - span.start_ms),
            end_ms: condensed_start + (padded_end - span.start_ms),
            source_start_ms: line.start_ms,
        });
    }

    let sidecar_spans = spans
        .iter()
        .zip(&condensed_starts)
        .map(|(span, &condensed_start_ms)| SidecarSpan {
            source_start_ms: span.start_ms,
            source_end_ms: span.end_ms,
            condensed_start_ms,
        })
        .collect();

    Ok(Sidecar {
        title: meta.title,
        source: meta.source,
        lang: meta.lang,
        // Stamped by `rebuild_deliverable` — condense only knows the files.
        show: None,
        show_id: None,
        caption_trust: meta.caption_trust,
        spans: sidecar_spans,
        lines: sidecar_lines,
    })
}

// ── ffmpeg execution ─────────────────────────────────────────────────────

/// Cut `spans` out of `input_audio` and concatenate them into `out_m4a`
/// (AAC). Small jobs run as a single `filter_complex` (one `atrim` per
/// span, then `concat`); jobs above [`SPANS_PER_BATCH`] spans are condensed
/// in batches to temp files next to `out_m4a`, then stitched losslessly
/// with the concat demuxer (`-f concat -c copy`). The parent directory of
/// `out_m4a` must already exist.
pub fn condense_audio(
    input_audio: &Path,
    spans: &[Span],
    out_m4a: &Path,
) -> Result<(), CondenseError> {
    condense_audio_batched(input_audio, spans, out_m4a, SPANS_PER_BATCH)
}

fn condense_audio_batched(
    input_audio: &Path,
    spans: &[Span],
    out_m4a: &Path,
    batch_size: usize,
) -> Result<(), CondenseError> {
    if spans.is_empty() {
        return Err(CondenseError::NoSpans);
    }
    if spans.len() <= batch_size {
        condense_single_pass(input_audio, spans, out_m4a)?;
        index_in_place(out_m4a);
        return Ok(());
    }

    // Batch temp files live NEXT TO the output (not the OS temp dir): same
    // volume as the destination, and the daemon's out_dir is always
    // writable. Unique name so concurrent condenses can't collide.
    let parent = out_m4a
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let work_dir =
        parent.join(format!(".savi-condense-tmp-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&work_dir).map_err(|e| io_err(&work_dir, e))?;
    let result =
        condense_in_batches(input_audio, spans, out_m4a, batch_size, &work_dir);
    let _ = fs::remove_dir_all(&work_dir); // best-effort cleanup on both paths
    result?;
    index_in_place(out_m4a);
    Ok(())
}

/// ffmpeg flags that make an output a **fragmented** MP4 (CMAF).
///
/// A plain MP4 keeps one index for the whole file, so playing three seconds
/// out of the middle means having the whole file — which is why a review card
/// wanting one line had to pull an entire episode. A fragmented file is a
/// chain of independently decodable ~2s pieces after a 729-byte init segment,
/// so a client fetches the init, the index, and the two fragments it needs:
/// about 67 KB instead of 3 MB.
///
/// Stream-copy safe and verified lossless — decoded audio is identical from
/// sample 0, with 23 ms of trailing padding and +0.4% file size. It stays an
/// ordinary MP4 that plays in a plain `<audio>`, so this is not a bet on any
/// particular client strategy (MSE, range requests, a protocol handler); every
/// one of them gets cheaper.
///
/// 2 s fragments: ~32 KB each, which keeps per-clip waste low without bloating
/// the index or multiplying requests.
///
/// The output still needs its up-front `sidx` (0.76.6): every writer runs
/// [`index_in_place`] on the finished file. Not ffmpeg's `+global_sidx`,
/// whose per-fragment index outgrows what older clients read — see
/// `fmp4_index`.
pub(crate) const FRAGMENT_ARGS: &[&str] =
    &["-movflags", "+cmaf", "-frag_duration", "2000000"];

/// Does this MP4 already carry fragments (`moof`)?
///
/// Structural, rather than trusting a filename or a marker: a half-finished
/// migration must not be able to convince a later run that a plain file is
/// already done, or vice versa.
pub fn is_fragmented_mp4(bytes: &[u8]) -> bool {
    let mut off = 0usize;
    while off + 8 <= bytes.len() {
        let sz = u32::from_be_bytes([
            bytes[off],
            bytes[off + 1],
            bytes[off + 2],
            bytes[off + 3],
        ]) as usize;
        if &bytes[off + 4..off + 8] == b"moof" {
            return true;
        }
        if sz < 8 {
            return false;
        }
        off += sz;
    }
    false
}

/// Is this a fragmented MP4 that ALSO carries a `sidx` before its first
/// fragment — the format [`FRAGMENT_ARGS`] writes since 0.76.6? Structural, for
/// the same reason as [`is_fragmented_mp4`]: the migration that adds the index
/// must never be convinced by anything but the bytes that it is done.
pub fn is_indexed_fragmented_mp4(bytes: &[u8]) -> bool {
    let mut off = 0usize;
    let mut sidx = false;
    while off + 8 <= bytes.len() {
        let sz = u32::from_be_bytes([
            bytes[off],
            bytes[off + 1],
            bytes[off + 2],
            bytes[off + 3],
        ]) as usize;
        match &bytes[off + 4..off + 8] {
            b"sidx" => sidx = true,
            b"moof" => return sidx,
            _ => {}
        }
        if sz < 8 {
            return false;
        }
        off += sz;
    }
    false
}

/// Give a finished fragmented file its up-front `sidx`, in place. Best effort:
/// a file the inserter refuses stays as it is — still a valid fragmented MP4
/// that plays exactly as before, only without the index.
pub fn index_in_place(path: &Path) {
    let Ok(bytes) = fs::read(path) else { return };
    match crate::fmp4_index::insert_sidx(&bytes) {
        Ok(indexed) => {
            let tmp = path.with_extension("indexing.tmp");
            if fs::write(&tmp, &indexed)
                .and_then(|()| fs::rename(&tmp, path))
                .is_err()
            {
                let _ = fs::remove_file(&tmp);
            }
        }
        Err(crate::fmp4_index::IndexError::NotApplicable) => {}
        Err(crate::fmp4_index::IndexError::Unsupported(why)) => {
            eprintln!("savi: left an audio file unindexed ({why})");
        }
    }
}

/// Bring audio bytes to the current format — fragmented AND indexed —
/// losslessly.
///
/// Already current: returned as is. Fragmented without the index (0.29.0 –
/// 0.76.5): the `sidx` is inserted directly, no ffmpeg. Anything else (a plain
/// MP4, or a fragmented layout the inserter refuses): remuxed through ffmpeg,
/// stream-copied, then indexed. ffmpeg cannot remux MP4 through a pipe — the
/// muxer seeks — so that path goes via temp files rather than stdin/stdout.
pub fn fragment_audio_bytes(input: &[u8]) -> Result<Vec<u8>, CondenseError> {
    if is_indexed_fragmented_mp4(input) {
        return Ok(input.to_vec());
    }
    if let Ok(indexed) = crate::fmp4_index::insert_sidx(input) {
        return Ok(indexed);
    }
    let dir = std::env::temp_dir()
        .join(format!("savi-frag-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| io_err(&dir, e))?;
    let result = (|| {
        let src = dir.join("in.m4a");
        let dst = dir.join("out.m4a");
        fs::write(&src, input).map_err(|e| io_err(&src, e))?;
        let mut cmd = crate::proc::tool("ffmpeg");
        cmd.args(["-hide_banner", "-nostdin", "-y", "-i"])
            .arg(&src)
            .args(["-c", "copy"])
            .args(FRAGMENT_ARGS)
            .arg(&dst);
        run_ffmpeg(cmd)?;
        let out = fs::read(&dst).map_err(|e| io_err(&dst, e))?;
        crate::fmp4_index::insert_sidx(&out).map_err(|e| {
            CondenseError::Parse(format!(
                "could not index the remuxed audio: {e:?}"
            ))
        })
    })();
    let _ = fs::remove_dir_all(&dir);
    result
}

fn condense_in_batches(
    input_audio: &Path,
    spans: &[Span],
    out_m4a: &Path,
    batch_size: usize,
    work_dir: &Path,
) -> Result<(), CondenseError> {
    let mut concat_list = String::new();
    for (i, chunk) in spans.chunks(batch_size).enumerate() {
        let part = work_dir.join(format!("batch-{i:04}.m4a"));
        condense_single_pass(input_audio, chunk, &part)?;
        // concat-demuxer line; a single quote in the path is escaped '\''.
        let escaped = part.display().to_string().replace('\'', "'\\''");
        concat_list.push_str(&format!("file '{escaped}'\n"));
    }
    let list_path = work_dir.join("concat.txt");
    fs::write(&list_path, concat_list).map_err(|e| io_err(&list_path, e))?;

    let mut cmd = crate::proc::tool("ffmpeg");
    cmd.args([
        "-hide_banner",
        "-nostdin",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
    ])
    .arg(&list_path)
    .args(["-c", "copy"])
    .args(FRAGMENT_ARGS)
    .arg(out_m4a);
    run_ffmpeg(cmd)
}

/// One ffmpeg invocation: trim every span out of the input's first audio
/// stream and concatenate, re-encoding to AAC.
fn condense_single_pass(
    input_audio: &Path,
    spans: &[Span],
    out_m4a: &Path,
) -> Result<(), CondenseError> {
    let mut cmd = crate::proc::tool("ffmpeg");
    cmd.args(["-hide_banner", "-nostdin", "-y", "-i"])
        .arg(input_audio)
        .args([
            "-filter_complex",
            &build_filter_complex(spans),
            "-map",
            "[out]",
            "-c:a",
            "aac",
        ])
        // Also here, not only in the concat: `condense_audio_batched` returns
        // this pass DIRECTLY when the spans fit one batch, which is the common
        // case. Fragmenting only the concat left most real episodes
        // unfragmented.
        .args(FRAGMENT_ARGS)
        .arg(out_m4a);
    run_ffmpeg(cmd)
}

fn run_ffmpeg(mut cmd: Command) -> Result<(), CondenseError> {
    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            CondenseError::FfmpegNotFound
        } else {
            CondenseError::FfmpegSpawn(e)
        }
    })?;
    if output.status.success() {
        return Ok(());
    }
    Err(CondenseError::Ffmpeg {
        status: output.status.code().unwrap_or(-1),
        stderr: stderr_tail(&String::from_utf8_lossy(&output.stderr)),
    })
}

/// ffmpeg stderr can run to megabytes; the actual error is at the end.
fn stderr_tail(stderr: &str) -> String {
    const MAX_LEN: usize = 2000;
    let trimmed = stderr.trim();
    if trimmed.len() <= MAX_LEN {
        return trimmed.to_string();
    }
    let mut cut = trimmed.len() - MAX_LEN;
    while !trimmed.is_char_boundary(cut) {
        cut += 1;
    }
    format!("… {}", &trimmed[cut..])
}

/// `[0:a]atrim=…,asetpts=PTS-STARTPTS[s0];…;[s0][s1]concat=n=K:v=0:a=1[out]`
fn build_filter_complex(spans: &[Span]) -> String {
    let mut filter = String::new();
    for (i, span) in spans.iter().enumerate() {
        filter.push_str(&format!(
            "[0:a]atrim=start={}:end={},asetpts=PTS-STARTPTS[s{i}];",
            format_seconds(span.start_ms),
            format_seconds(span.end_ms),
        ));
    }
    for i in 0..spans.len() {
        filter.push_str(&format!("[s{i}]"));
    }
    filter.push_str(&format!("concat=n={}:v=0:a=1[out]", spans.len()));
    filter
}

/// Milliseconds → ffmpeg seconds, e.g. `750` → `"0.750"`.
fn format_seconds(ms: i64) -> String {
    format!("{}.{:03}", ms / 1000, ms % 1000)
}

/// Source duration in ms via `ffprobe`, or `None` when ffprobe is missing
/// or fails — duration is an enhancement (end-clamping + reporting), never
/// a hard requirement.
pub fn probe_duration_ms(path: &Path) -> Option<i64> {
    let output = crate::proc::tool("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration"])
        .args(["-of", "default=noprint_wrappers=1:nokey=1"])
        .arg(path)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let seconds: f64 = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .ok()?;
    (seconds.is_finite() && seconds >= 0.0)
        .then_some((seconds * 1000.0).round() as i64)
}

fn io_err(path: &Path, source: std::io::Error) -> CondenseError {
    CondenseError::Io {
        path: path.to_path_buf(),
        source,
    }
}

// ── Top level ────────────────────────────────────────────────────────────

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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::{Path, PathBuf};

    // ── Subtitle parsing ─────────────────────────────────────────────────
    // The parser itself lives (and is tested) in savi-core::subtitle; here
    // only the error mapping into CondenseError is daemon behaviour.

    #[test]
    fn parse_errors_surface_as_condense_parse() {
        let srt = "1\n00:00:oops,000 --> 00:00:02,000\nBad\n";
        let err = parse_subtitles(srt).unwrap_err();
        assert!(matches!(err, CondenseError::Parse(_)), "got: {err:?}");
    }

    // ── Span merging ─────────────────────────────────────────────────────

    fn sub(index: usize, start_ms: i64, end_ms: i64) -> SubtitleLine {
        SubtitleLine {
            index,
            start_ms,
            end_ms,
            text: format!("line {index}"),
        }
    }

    #[test]
    fn merge_pads_lines_and_clamps_at_zero() {
        let spans = merge_spans(&[sub(0, 100, 1000)], None);
        assert_eq!(
            spans,
            vec![Span {
                start_ms: 0,
                end_ms: 1250
            }]
        );
    }

    #[test]
    fn merge_clamps_at_total_duration_and_drops_lines_past_the_end() {
        let spans = merge_spans(
            &[sub(0, 9000, 9900), sub(1, 12_000, 13_000)],
            Some(10_000),
        );
        assert_eq!(
            spans,
            vec![Span {
                start_ms: 8750,
                end_ms: 10_000
            }]
        );
    }

    // ── Full-audio spans (play-time condensation, SV-30 follow-up) ───────

    #[test]
    fn full_spans_are_the_audible_coverage_not_line_windows() {
        // The deliverable keeps EVERYTHING that was audibly captured —
        // condensing to dialogue is a play-time choice now, because cutting
        // the connective audio harms episodic recall (founder call).
        let spans = full_spans(Some(&[(10_000, 25_000)]), Some(30_000));
        assert_eq!(
            spans,
            vec![Span {
                start_ms: 10_000,
                end_ms: 25_000
            }]
        );

        // Clamped into the real audio; degenerate ranges vanish.
        let spans = full_spans(
            Some(&[(-500, 4_000), (6_000, 6_000), (28_000, 99_000)]),
            Some(30_000),
        );
        assert_eq!(
            spans,
            vec![
                Span {
                    start_ms: 0,
                    end_ms: 4_000
                },
                Span {
                    start_ms: 28_000,
                    end_ms: 30_000
                }
            ]
        );
    }

    #[test]
    fn full_spans_default_to_the_whole_source_without_coverage_info() {
        // The manual-ingest path has no coverage ranges: the whole file is
        // the capture.
        let spans = full_spans(None, Some(30_000));
        assert_eq!(
            spans,
            vec![Span {
                start_ms: 0,
                end_ms: 30_000
            }]
        );
        assert!(
            full_spans(None, None).is_empty(),
            "nothing measurable → no spans"
        );
    }

    #[test]
    fn full_sidecar_keeps_lines_in_place_and_clamps_edge_leaners() {
        // One span covering [10s, 25s]. A fully-inside line keeps its
        // position; a line leaning over the coverage edge (pulled in by the
        // lines_in_ranges PAD tolerance) is CLAMPED to the span instead of
        // failing the whole rebuild.
        let spans = full_spans(Some(&[(10_000, 25_000)]), Some(30_000));
        let lines = vec![sub(0, 9_900, 11_000), sub(1, 20_000, 21_000)];
        let meta = SidecarMeta {
            title: None,
            source: None,
            lang: None,
            caption_trust: None,
        };
        let sidecar =
            build_sidecar_clamped(&lines, &spans, Some(30_000), meta).unwrap();

        assert_eq!(sidecar.lines.len(), 2);
        // Edge leaner: padded window [9650, 11250] clamps to the span start.
        assert_eq!(sidecar.lines[0].start_ms, 0);
        assert_eq!(sidecar.lines[0].end_ms, 1_250);
        assert_eq!(sidecar.lines[0].source_start_ms, 9_900);
        // Interior line: padded [19750, 21250] − span start 10_000.
        assert_eq!(sidecar.lines[1].start_ms, 9_750);
        assert_eq!(sidecar.lines[1].end_ms, 11_250);
    }

    #[test]
    fn full_sidecar_drops_a_line_with_no_covering_span() {
        let spans = full_spans(Some(&[(10_000, 25_000)]), Some(30_000));
        let lines = vec![sub(0, 2_000, 3_000), sub(1, 20_000, 21_000)];
        let meta = SidecarMeta {
            title: None,
            source: None,
            lang: None,
            caption_trust: None,
        };
        let sidecar =
            build_sidecar_clamped(&lines, &spans, Some(30_000), meta).unwrap();
        assert_eq!(sidecar.lines.len(), 1, "uncaptured dialogue is not listed");
        assert_eq!(sidecar.lines[0].index, 1);
    }

    #[test]
    fn merge_joins_when_padded_gap_is_below_threshold() {
        // Padded: [750, 2250] and [3449, 4750] — gap 1199 < 1200 → one span.
        let spans =
            merge_spans(&[sub(0, 1000, 2000), sub(1, 3699, 4500)], None);
        assert_eq!(
            spans,
            vec![Span {
                start_ms: 750,
                end_ms: 4750
            }]
        );
    }

    #[test]
    fn merge_keeps_spans_separate_at_or_above_threshold() {
        // Padded: [750, 2250] and [3450, 4750] — gap exactly 1200 → no join.
        let spans =
            merge_spans(&[sub(0, 1000, 2000), sub(1, 3700, 4500)], None);
        assert_eq!(
            spans,
            vec![
                Span {
                    start_ms: 750,
                    end_ms: 2250
                },
                Span {
                    start_ms: 3450,
                    end_ms: 4750
                }
            ]
        );
    }

    #[test]
    fn merge_swallows_overlapping_simultaneous_cues() {
        // A sign cue inside a dialogue cue (negative gap) merges cleanly.
        let spans =
            merge_spans(&[sub(0, 1000, 3000), sub(1, 1500, 2000)], None);
        assert_eq!(
            spans,
            vec![Span {
                start_ms: 750,
                end_ms: 3250
            }]
        );
    }

    // ── Covered-range filtering (partial captures) ───────────────────────

    /// Three well-separated lines: a partial capture covers some, not all.
    fn ranged_lines() -> Vec<SubtitleLine> {
        vec![
            sub(0, 0, 2000),
            sub(1, 10_000, 12_000),
            sub(2, 100_000, 102_000),
        ]
    }

    fn kept_indexes(kept: &[SubtitleLine]) -> Vec<usize> {
        kept.iter().map(|l| l.index).collect()
    }

    #[test]
    fn lines_in_ranges_keeps_only_lines_inside_a_single_range() {
        let kept = lines_in_ranges(&ranged_lines(), &[(0, 3000)], 250);
        assert_eq!(
            kept_indexes(&kept),
            vec![0],
            "only the 0-2000ms line overlaps (0,3000)"
        );
    }

    #[test]
    fn lines_in_ranges_keeps_lines_across_multiple_disjoint_ranges() {
        let kept = lines_in_ranges(
            &ranged_lines(),
            &[(0, 3000), (99_000, 103_000)],
            250,
        );
        assert_eq!(
            kept_indexes(&kept),
            vec![0, 2],
            "first and third lines are covered; the 10-12s line falls in the \
                 gap"
        );
    }

    #[test]
    fn lines_in_ranges_pad_pulls_in_a_line_just_outside_a_range() {
        // Range ends 200ms before the 10000ms line starts. With pad 250 the
        // padded line window reaches back into the range and is kept; with no
        // pad the same line is dropped (proving the slack is what catches it).
        let lines = ranged_lines();
        let just_short = &[(0, 9800)];
        assert_eq!(
            kept_indexes(&lines_in_ranges(&lines, just_short, 250)),
            vec![0, 1],
            "pad 250 bridges the 200ms gap to the 10-12s line"
        );
        assert_eq!(
            kept_indexes(&lines_in_ranges(&lines, just_short, 0)),
            vec![0],
            "without pad the 10-12s line is outside (0,9800)"
        );
    }

    #[test]
    fn lines_in_ranges_empty_ranges_keeps_nothing() {
        let kept = lines_in_ranges(&ranged_lines(), &[], 250);
        assert!(kept.is_empty(), "no covered audio → no kept lines");
    }

    // ── Sidecar offset remap ─────────────────────────────────────────────

    /// Two lines inside one merged span + a third in its own span.
    fn sidecar_fixture() -> (Vec<SubtitleLine>, Vec<Span>) {
        let lines =
            vec![sub(0, 1000, 2000), sub(1, 2500, 3500), sub(2, 7000, 8000)];
        let spans = merge_spans(&lines, None);
        assert_eq!(
            spans,
            vec![
                Span {
                    start_ms: 750,
                    end_ms: 3750
                },
                Span {
                    start_ms: 6750,
                    end_ms: 8250
                }
            ]
        );
        (lines, spans)
    }

    #[test]
    fn sidecar_remaps_lines_into_the_condensed_timeline() {
        let (lines, spans) = sidecar_fixture();
        let sc = build_sidecar(&lines, &spans, None, SidecarMeta::default())
            .unwrap();

        assert_eq!(
            sc.spans,
            vec![
                SidecarSpan {
                    source_start_ms: 750,
                    source_end_ms: 3750,
                    condensed_start_ms: 0
                },
                SidecarSpan {
                    source_start_ms: 6750,
                    source_end_ms: 8250,
                    condensed_start_ms: 3000
                },
            ]
        );
        assert_eq!(
            sc.lines,
            vec![
                // First line of span 0: padded start == span start → condensed
                // 0.
                SidecarLine {
                    index: 0,
                    text: "line 0".into(),
                    start_ms: 0,
                    end_ms: 1500,
                    source_start_ms: 1000
                },
                // Second line INSIDE the same merged span.
                SidecarLine {
                    index: 1,
                    text: "line 1".into(),
                    start_ms: 1500,
                    end_ms: 3000,
                    source_start_ms: 2500
                },
                // First line of span 1 starts where span 0's audio ended.
                SidecarLine {
                    index: 2,
                    text: "line 2".into(),
                    start_ms: 3000,
                    end_ms: 4500,
                    source_start_ms: 7000
                },
            ]
        );
    }

    #[test]
    fn sidecar_serializes_camel_case_and_round_trips() {
        let (lines, spans) = sidecar_fixture();
        let meta = SidecarMeta {
            title: Some("ep1".into()),
            source: Some("tone.m4a".into()),
            lang: Some("es".into()),
            caption_trust: Some("human".into()),
        };
        let sc = build_sidecar(&lines, &spans, None, meta).unwrap();

        let json = serde_json::to_string(&sc).unwrap();
        assert!(json.contains("\"condensedStartMs\":0"), "json was: {json}");
        assert!(json.contains("\"sourceStartMs\":1000"), "json was: {json}");
        assert!(json.contains("\"startMs\":"), "json was: {json}");
        assert!(json.contains("\"title\":\"ep1\""), "json was: {json}");
        assert!(
            json.contains("\"captionTrust\":\"human\""),
            "json was: {json}"
        );

        let back: Sidecar = serde_json::from_str(&json).unwrap();
        assert_eq!(back, sc);
    }

    #[test]
    fn sidecar_without_caption_trust_reads_back_and_omits_the_field() {
        // Every sidecar written before captionTrust existed must still load,
        // and an unknown-provenance episode must not gain a null field.
        let (lines, spans) = sidecar_fixture();
        let sc = build_sidecar(&lines, &spans, None, SidecarMeta::default())
            .unwrap();
        let json = serde_json::to_string(&sc).unwrap();
        assert!(
            !json.contains("captionTrust"),
            "absent trust must be skipped: {json}"
        );

        let legacy = concat!(
            r#"{"title":"old","source":null,"lang":"ja","spans":[],"lines":["#,
            r#"]}"#,
        );
        let back: Sidecar = serde_json::from_str(legacy).unwrap();
        assert_eq!(back.caption_trust, None);
        assert_eq!(back.title.as_deref(), Some("old"));
    }

    #[test]
    fn the_clamped_builder_carries_metadata_exactly_like_the_strict_one() {
        // build_sidecar_clamped is the full-audio sibling of build_sidecar, and
        // the two constructors drift silently: a field added to SidecarMeta for
        // one of them compiles fine while the other quietly drops it, so a
        // full-audio episode loses provenance with nothing failing. That is
        // precisely how captionTrust went missing when YouTube ingest landed.
        let spans = full_spans(Some(&[(10_000, 25_000)]), Some(30_000));
        let lines = vec![sub(0, 20_000, 21_000)];
        let meta = SidecarMeta {
            title: Some("ep1".into()),
            source: Some("tone.m4a".into()),
            lang: Some("es".into()),
            caption_trust: Some("human".into()),
        };
        let sc =
            build_sidecar_clamped(&lines, &spans, Some(30_000), meta).unwrap();

        assert_eq!(sc.caption_trust.as_deref(), Some("human"));
        assert_eq!(sc.title.as_deref(), Some("ep1"));
        assert_eq!(sc.source.as_deref(), Some("tone.m4a"));
        assert_eq!(sc.lang.as_deref(), Some("es"));
    }

    #[test]
    fn sidecar_rejects_lines_outside_the_given_spans() {
        let lines = vec![sub(0, 1000, 2000)];
        let err = build_sidecar(&lines, &[], None, SidecarMeta::default())
            .unwrap_err();
        assert!(
            matches!(err, CondenseError::LineOutsideSpans { index: 0 }),
            "got: {err:?}"
        );
    }

    // ── ffmpeg command construction (no ffmpeg needed) ───────────────────

    #[test]
    fn filter_complex_chains_atrim_per_span_into_concat() {
        let spans = [
            Span {
                start_ms: 750,
                end_ms: 3750,
            },
            Span {
                start_ms: 6750,
                end_ms: 8250,
            },
        ];
        assert_eq!(
            build_filter_complex(&spans),
            "[0:a]atrim=start=0.750:end=3.750,asetpts=PTS-STARTPTS[s0];\
             [0:a]atrim=start=6.750:end=8.250,asetpts=PTS-STARTPTS[s1];\
             [s0][s1]concat=n=2:v=0:a=1[out]"
        );
    }

    /// An empty span list has two very different causes, and the message the
    /// user reads must tell them apart. Blaming "no usable cues" when the
    /// subtitles were perfect sent a real investigation to the wrong component
    /// while the tap had been recording digital silence for days.
    #[test]
    fn a_silent_capture_is_not_reported_as_a_subtitle_problem() {
        // Coverage was claimed, then wholly eliminated by silence subtraction:
        // audio was recorded, none of it was audible.
        assert!(matches!(
            span_failure(Some(&[(0, 19_631)])),
            CondenseError::NoAudibleAudio
        ));
        // No coverage claimed at all — the subtitle/cue story is the right one.
        assert!(matches!(span_failure(None), CondenseError::NoSpans));
        assert!(matches!(span_failure(Some(&[])), CondenseError::NoSpans));
    }

    /// Mirrors the decision made at the empty-spans branch in `condense_take`.
    fn span_failure(covered_ranges: Option<&[(i64, i64)]>) -> CondenseError {
        if covered_ranges.is_some_and(|r| !r.is_empty()) {
            CondenseError::NoAudibleAudio
        } else {
            CondenseError::NoSpans
        }
    }

    #[test]
    fn the_silent_capture_message_names_the_permission_not_the_subtitles() {
        let msg = CondenseError::NoAudibleAudio.to_string();
        assert!(msg.contains("only silence"), "{msg}");
        assert!(msg.contains("Screen & System Audio Recording"), "{msg}");
        assert!(!msg.contains("cues"), "must not blame subtitles: {msg}");
    }

    #[test]
    fn format_seconds_pads_millis() {
        assert_eq!(format_seconds(0), "0.000");
        assert_eq!(format_seconds(750), "0.750");
        assert_eq!(format_seconds(61_005), "61.005");
    }

    #[test]
    fn condense_audio_rejects_empty_spans_before_touching_ffmpeg() {
        let err =
            condense_audio(Path::new("in.m4a"), &[], Path::new("out.m4a"))
                .unwrap_err();
        assert!(matches!(err, CondenseError::NoSpans), "got: {err:?}");
    }

    #[test]
    fn condense_rejects_episode_ids_with_path_separators() {
        let err = condense(
            Path::new("subs.srt"),
            Path::new("audio.m4a"),
            Path::new("out"),
            "../escape",
            None,
        )
        .unwrap_err();
        assert!(
            matches!(err, CondenseError::InvalidEpisodeId(_)),
            "got: {err:?}"
        );
    }

    // ── Integration (gated on ffmpeg/ffprobe on PATH) ────────────────────

    fn tool_on_path(tool: &str) -> bool {
        crate::proc::tool(tool)
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    /// Scratch space under the workspace target dir (kept inside the repo so
    /// sandboxed test runs never write outside it). Unique per test.
    fn test_scratch_dir(tag: &str) -> PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target/condense-test-scratch")
            .join(format!("{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Generate a `secs`-long 440 Hz test tone with ffmpeg.
    fn gen_tone(dir: &Path, secs: u32) -> PathBuf {
        let path = dir.join("tone.m4a");
        let output = crate::proc::tool("ffmpeg")
            .args(["-hide_banner", "-nostdin", "-y", "-f", "lavfi", "-i"])
            .arg(format!("sine=frequency=440:duration={secs}"))
            .args(["-c:a", "aac"])
            .arg(&path)
            .output()
            .expect("spawn ffmpeg for test tone");
        assert!(
            output.status.success(),
            "tone generation failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        path
    }

    /// Read an MP4's top-level box types, in order.
    fn box_types(path: &Path) -> Vec<String> {
        let d = fs::read(path).expect("read mp4");
        let (mut off, mut out) = (0usize, Vec::new());
        while off + 8 <= d.len() {
            let sz = u32::from_be_bytes([
                d[off],
                d[off + 1],
                d[off + 2],
                d[off + 3],
            ]) as usize;
            if sz < 8 {
                break;
            }
            out.push(
                String::from_utf8_lossy(&d[off + 4..off + 8]).into_owned(),
            );
            off += sz;
        }
        out
    }

    /// The deliverable must be FRAGMENTED, or a client wanting three seconds
    /// of it has to take the whole file — the cost this format change exists
    /// to remove. Asserted structurally rather than by trusting the flags,
    /// since an ffmpeg that silently ignored them would leave no other trace.
    #[test]
    fn the_condensed_deliverable_is_a_fragmented_mp4() {
        if !tool_on_path("ffmpeg") {
            eprintln!(
                "skipping the_condensed_deliverable_is_a_fragmented_mp4: \
                 no ffmpeg"
            );
            return;
        }
        let dir = test_scratch_dir("frag");
        let tone = gen_tone(&dir, 10);
        let out = dir.join("out.m4a");
        condense_audio(
            &tone,
            &[Span {
                start_ms: 0,
                end_ms: 8000,
            }],
            &out,
        )
        .unwrap();

        let boxes = box_types(&out);
        assert!(
            boxes.iter().any(|b| b == "moof"),
            "no moof — not fragmented: {boxes:?}"
        );
        // The init segment must come FIRST: a client fetches it before it can
        // decode any fragment, and a trailing index would cost an extra
        // round trip to the end of the file every single time.
        let moov = boxes.iter().position(|b| b == "moov").expect("moov");
        let moof = boxes.iter().position(|b| b == "moof").expect("moof");
        assert!(moov < moof, "moov must precede the fragments: {boxes:?}");
        // Several fragments, i.e. the duration actually took effect — one
        // giant fragment would be a plain file wearing a moof.
        let n = boxes.iter().filter(|b| *b == "moof").count();
        assert!(
            n >= 2,
            "expected multiple ~2s fragments, got {n}: {boxes:?}"
        );
        // And INDEXED up front: without a `sidx` between the init and the
        // first fragment, Chrome cannot learn the duration (the empty CMAF
        // moov says 0) or seek ahead without reading every fragment first.
        let sidx = boxes
            .iter()
            .position(|b| b == "sidx")
            .expect("no sidx — duration unknowable up front");
        assert!(
            moov < sidx && sidx < moof,
            "sidx must sit between moov and the first moof: {boxes:?}"
        );
        assert!(is_indexed_fragmented_mp4(&fs::read(&out).unwrap()));
    }

    #[test]
    fn is_fragmented_mp4_reads_structure_not_guesses() {
        // Real layouts, shortened: a plain file (index last) and a fragmented
        // one. Garbage and truncation must answer "no" rather than loop or
        // panic — this runs on bytes fetched from Drive.
        // Sizes must match the bytes present: 0x0c = the 12-byte ftyp below.
        let plain =
            b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08free\x00\x00\x00\x08mdat";
        assert!(!is_fragmented_mp4(plain));
        let frag =
            b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\x00\x00\x00\x08moof";
        assert!(is_fragmented_mp4(frag));
        assert!(!is_fragmented_mp4(b""));
        assert!(!is_fragmented_mp4(b"not an mp4 at all"));
        // A zero-length box would otherwise spin forever.
        assert!(!is_fragmented_mp4(
            b"\x00\x00\x00\x00abcd\x00\x00\x00\x08moof"
        ));
    }

    #[test]
    fn is_indexed_fragmented_mp4_wants_a_sidx_before_the_first_fragment() {
        let indexed = b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\
            \x00\x00\x00\x08sidx\x00\x00\x00\x08moof";
        assert!(is_indexed_fragmented_mp4(indexed));
        // Fragmented but unindexed — the 0.29.0 format every old episode has.
        let unindexed =
            b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\x00\x00\x00\x08moof";
        assert!(!is_indexed_fragmented_mp4(unindexed));
        // A sidx AFTER the fragments indexes nothing a streaming reader sees.
        let late = b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\
            \x00\x00\x00\x08moof\x00\x00\x00\x08sidx";
        assert!(!is_indexed_fragmented_mp4(late));
        // A plain file with a sidx is not fragmented.
        let plain =
            b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08sidx\x00\x00\x00\x08mdat";
        assert!(!is_indexed_fragmented_mp4(plain));
        assert!(!is_indexed_fragmented_mp4(b""));
        assert!(!is_indexed_fragmented_mp4(
            b"\x00\x00\x00\x00sidx\x00\x00\x00\x08moof"
        ));
    }

    #[test]
    fn fragment_audio_bytes_indexes_an_unindexed_fragmented_file_losslessly() {
        if !tool_on_path("ffmpeg") {
            eprintln!(
                "skipping fragment_audio_bytes_indexes_an_unindexed_\
                 fragmented_file_losslessly: no ffmpeg"
            );
            return;
        }
        let dir = test_scratch_dir("fragindex");
        let tone = gen_tone(&dir, 8);
        // The pre-index format: what every already-migrated episode is.
        let old = dir.join("old.m4a");
        let status = crate::proc::tool("ffmpeg")
            .args(["-hide_banner", "-nostdin", "-y", "-i"])
            .arg(&tone)
            .args([
                "-c",
                "copy",
                "-movflags",
                "+cmaf",
                "-frag_duration",
                "2000000",
            ])
            .arg(&old)
            .status()
            .unwrap();
        assert!(status.success());
        let old_bytes = fs::read(&old).unwrap();
        assert!(
            is_fragmented_mp4(&old_bytes)
                && !is_indexed_fragmented_mp4(&old_bytes)
        );

        let out = fragment_audio_bytes(&old_bytes).expect("index");
        assert!(
            is_indexed_fragmented_mp4(&out),
            "output must carry a sidx up front"
        );
        // Same audio: a stream copy decodes to identical PCM.
        let pcm = |bytes: &[u8], name: &str| {
            let p = dir.join(name);
            fs::write(&p, bytes).unwrap();
            crate::proc::tool("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(&p)
                .args(["-f", "s16le", "-ac", "1", "-"])
                .output()
                .unwrap()
                .stdout
        };
        assert_eq!(
            pcm(&old_bytes, "a.m4a"),
            pcm(&out, "b.m4a"),
            "the remux changed the audio"
        );
    }

    #[test]
    fn fragment_audio_bytes_converts_and_is_idempotent() {
        if !tool_on_path("ffmpeg") {
            eprintln!(
                "skipping \
                 fragment_audio_bytes_converts_and_is_idempotent: no ffmpeg"
            );
            return;
        }
        let dir = test_scratch_dir("fragbytes");
        let tone = gen_tone(&dir, 6);
        let plain = fs::read(&tone).unwrap();
        assert!(
            !is_fragmented_mp4(&plain),
            "fixture should start unfragmented"
        );

        let out = fragment_audio_bytes(&plain).expect("fragment");
        assert!(is_fragmented_mp4(&out), "output must carry fragments");
        assert!(is_indexed_fragmented_mp4(&out), "and an up-front index");
        // A stream copy, so it stays about the same size — a re-encode or a
        // truncation would show up here as a large swing.
        let ratio = out.len() as f64 / plain.len() as f64;
        assert!(
            (0.9..1.2).contains(&ratio),
            "size ratio {ratio} suggests a re-encode"
        );

        // Re-running is a no-op the caller can rely on: the migration retries
        // per episode and must not re-pay ffmpeg or stack fragments.
        let again = fragment_audio_bytes(&out).expect("re-fragment");
        assert!(is_fragmented_mp4(&again));
    }

    #[test]
    fn parse_silencedetect_reads_ffmpegs_pairs() {
        let out = "\
[silencedetect @ 0x1] silence_start: 4.5
[silencedetect @ 0x1] silence_end: 9.25 | silence_duration: 4.75
[silencedetect @ 0x1] silence_start: 20
[silencedetect @ 0x1] silence_end: 22.5 | silence_duration: 2.5
";
        assert_eq!(
            parse_silencedetect(out),
            vec![(4500, 9250), (20_000, 22_500)]
        );
        assert!(parse_silencedetect("nothing here").is_empty());

        // A file that ENDS in silence emits a start with no end. Dropping it
        // would leave the silent tail claimed as covered, which is exactly the
        // partial-capture case this exists for.
        let open = "[silencedetect @ 0x1] silence_start: 30.5\n";
        assert_eq!(parse_silencedetect(open), vec![(30_500, i64::MAX)]);
    }

    #[test]
    fn subtract_ranges_cuts_holes_out_of_coverage() {
        // Hole in the middle splits the range.
        assert_eq!(
            subtract_ranges(&[(0, 100)], &[(40, 60)]),
            vec![(0, 40), (60, 100)]
        );
        // Holes at the edges trim it.
        assert_eq!(subtract_ranges(&[(0, 100)], &[(0, 30)]), vec![(30, 100)]);
        assert_eq!(
            subtract_ranges(&[(0, 100)], &[(80, i64::MAX)]),
            vec![(0, 80)]
        );
        // A hole swallowing the range leaves nothing — the whole take was dead
        // air, and no line should be kept.
        assert!(subtract_ranges(&[(10, 90)], &[(0, 200)]).is_empty());
        // Non-overlapping holes and empty inputs are no-ops.
        assert_eq!(subtract_ranges(&[(0, 50)], &[(60, 70)]), vec![(0, 50)]);
        assert_eq!(subtract_ranges(&[(0, 50)], &[]), vec![(0, 50)]);
        assert!(subtract_ranges(&[], &[(0, 10)]).is_empty());
        // Multiple holes in one range.
        assert_eq!(
            subtract_ranges(&[(0, 100)], &[(10, 20), (50, 60)]),
            vec![(0, 10), (20, 50), (60, 100)]
        );
    }

    /// The founder's episode, in miniature: a capture that RECORDED the whole
    /// timeline but only had sound for part of it.
    ///
    /// The take claims full coverage (it is derived from recorded duration,
    /// not from signal), so before this fix every line survived and the
    /// deliverable promised audio it did not have — 469 lines, 229 of them
    /// silent, and an episode that was half zeros.
    #[test]
    fn lines_over_recorded_silence_are_dropped() {
        if !tool_on_path("ffmpeg") {
            eprintln!(
                "skipping lines_over_recorded_silence_are_dropped: no ffmpeg"
            );
            return;
        }
        let dir = test_scratch_dir("silentcov");
        // 20s master: tone for 0-6s, digital silence 6-14s, tone 14-20s.
        let master = dir.join("master.wav");
        let ok = crate::proc::tool("ffmpeg")
            .args([
                "-hide_banner",
                "-nostdin",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=6",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=44100:cl=mono:d=8",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=6",
                "-filter_complex",
                "[0:a][1:a][2:a]concat=n=3:v=0:a=1[out]",
                "-map",
                "[out]",
            ])
            .arg(&master)
            .output()
            .unwrap();
        assert!(
            ok.status.success(),
            "{}",
            String::from_utf8_lossy(&ok.stderr)
        );

        let srt = dir.join("ep.srt");
        fs::write(
            &srt,
            "1\n00:00:01,000 --> 00:00:03,000\nCon audio.\n\n\
             2\n00:00:08,000 --> 00:00:11,000\nSin audio.\n\n\
             3\n00:00:16,000 --> 00:00:18,000\nCon audio otra vez.\n",
        )
        .unwrap();

        // The take claims it covers everything — which is what the recorder
        // reports, silence included.
        let out =
            condense(&srt, &master, &dir, "ep", Some(&[(0, 20_000)])).unwrap();
        let sidecar: crate::condense::Sidecar = serde_json::from_str(
            &fs::read_to_string(dir.join("ep.sidecar.json")).unwrap(),
        )
        .unwrap();
        let texts: Vec<&str> =
            sidecar.lines.iter().map(|l| l.text.as_str()).collect();

        assert_eq!(
            texts,
            vec!["Con audio.", "Con audio otra vez."],
            "the silent line must not survive"
        );
        assert_eq!(out.total_lines, 2);
    }

    #[test]
    fn end_to_end_condense_with_ffmpeg() {
        if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
            eprintln!(
                "skipping end_to_end_condense_with_ffmpeg: ffmpeg/ffprobe \
                 not on PATH"
            );
            return;
        }
        let dir = test_scratch_dir("e2e");
        let tone = gen_tone(&dir, 10);
        let srt_path = dir.join("ep.srt");
        // Padded+merged: [750, 3750] + [6750, 8250] → kept 4500 ms.
        fs::write(
            &srt_path,
            "1\n00:00:01,000 --> 00:00:02,000\nHola mundo.\n\n\
             2\n00:00:02,500 --> 00:00:03,500\n¿Cómo estás?\n\n\
             3\n00:00:07,000 --> 00:00:08,000\nMuy bien.\n",
        )
        .unwrap();

        let out_dir = dir.join("out");
        // No coverage info (manual ingest) → the WHOLE file is the capture.
        // Dialogue-only condensing is a play-time choice now, so the
        // deliverable keeps every captured millisecond.
        let out = condense(&srt_path, &tone, &out_dir, "ep1", None).unwrap();

        assert_eq!(out.audio_path, out_dir.join("ep1.m4a"));
        assert_eq!(out.sidecar_path, out_dir.join("ep1.sidecar.json"));
        assert!(out.audio_path.is_file(), "deliverable m4a must exist");
        assert!(out.sidecar_path.is_file(), "sidecar json must exist");
        assert_eq!(out.total_lines, 3);
        assert!(
            (out.kept_duration_ms - 10_000).abs() <= 300,
            "full audio kept, got {} ms",
            out.kept_duration_ms
        );

        let source = out
            .source_duration_ms
            .expect("ffprobe present → source duration");
        assert!(
            (source - 10_000).abs() <= 300,
            "source duration was {source} ms"
        );

        let condensed =
            probe_duration_ms(&out.audio_path).expect("probe condensed output");
        assert!(
            (condensed - out.kept_duration_ms).abs() <= 300,
            "condensed duration {condensed} ms vs kept {} ms",
            out.kept_duration_ms
        );

        let sidecar: Sidecar = serde_json::from_str(
            &fs::read_to_string(&out.sidecar_path).unwrap(),
        )
        .unwrap();
        assert_eq!(sidecar.title.as_deref(), Some("ep1"));
        assert_eq!(sidecar.lines.len(), 3);
        let mut prev_start = -1;
        for line in &sidecar.lines {
            assert!(
                line.start_ms > prev_start,
                "line starts must be monotonic: {sidecar:?}"
            );
            assert!(
                line.start_ms >= 0 && line.start_ms < line.end_ms,
                "bad window: {line:?}"
            );
            assert!(
                line.end_ms <= out.kept_duration_ms,
                "line past kept audio: {line:?}"
            );
            prev_start = line.start_ms;
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn batched_condense_stitches_chunks_with_the_concat_demuxer() {
        if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
            eprintln!(
                "skipping \
                 batched_condense_stitches_chunks_with_the_concat_demuxer: \
                 ffmpeg/ffprobe not on PATH"
            );
            return;
        }
        let dir = test_scratch_dir("batched");
        let tone = gen_tone(&dir, 30);
        // 5 spans × 1500 ms with batch_size 2 → 3 batch files + demuxer pass.
        let spans: Vec<Span> = (0..5)
            .map(|i| Span {
                start_ms: i * 5000 + 1000,
                end_ms: i * 5000 + 2500,
            })
            .collect();

        let out = dir.join("batched.m4a");
        condense_audio_batched(&tone, &spans, &out, 2).unwrap();

        let condensed = probe_duration_ms(&out).expect("probe batched output");
        assert!(
            (condensed - 7500).abs() <= 300,
            "batched duration was {condensed} ms"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
