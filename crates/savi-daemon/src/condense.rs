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

mod fragment;
mod media;
mod pipeline;
mod ranges;
mod sidecar;
mod silence;

pub(crate) use fragment::FRAGMENT_ARGS;
pub use fragment::{
    fragment_audio_bytes, index_in_place, is_fragmented_mp4,
    is_indexed_fragmented_mp4,
};
use media::{
    build_filter_complex, condense_audio_batched, format_seconds, io_err,
    run_ffmpeg,
};
pub use media::{condense_audio, probe_duration_ms};
pub use pipeline::{condense, CondenseOutput};
use ranges::padded_window;
pub use ranges::{
    full_spans, lines_in_ranges, merge_spans, subtract_ranges, JOIN_GAP_MS,
    PAD_MS,
};
pub use sidecar::{
    build_sidecar, build_sidecar_clamped, Sidecar, SidecarLine, SidecarMeta,
    SidecarSpan,
};
pub use silence::{parse_silencedetect, silent_ranges};

use std::fs;

use std::path::{Path, PathBuf};

// Still the type in these signatures; the SPAWNS go through `crate::proc`.
use std::process::Command;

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

#[cfg(test)]
mod tests;
