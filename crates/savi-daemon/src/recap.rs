//! Recap reel: a generated audio outro for a condensed episode.
//!
//! Milestone-3 "magic" (docs/learning/immersion-loop-design.md): after passive
//! listening, a short (~2-minute) reel replays each word-box word's best
//! line straight from the condensed audio — the line ×2 with a breath
//! between repeats and a longer pause between words — so the day's hard
//! words get one more spaced, in-context pass while the episode is warm.
//!
//! Two halves, split like `condense.rs`:
//! 1. [`plan_reel`] — PURE: sidecar lines + chosen words → a [`ReelSegment`]
//!    sequence on the CONDENSED timeline (clip times come straight from
//!    [`crate::condense::SidecarLine`] windows). Exhaustively unit-tested.
//! 2. [`build_reel`] — ffmpeg assembly: `atrim` per clip out of the
//!    condensed `.m4a`, `anullsrc` per silence, every segment normalized to
//!    one sample format/rate/layout, then concat with a re-encode to AAC.
//!
//! ── TTS gloss insertion point (provider undecided) ──────────────────────
//! The design calls for "line audio ×2 + a one-line TTS gloss" per word.
//! TTS is deliberately absent from this milestone. When a provider lands:
//! - add a `ReelSegment::Gloss { lemma: String }` variant; the planner emits
//!   it after the line repeats, before the word gap (the exact spot is
//!   marked `GLOSS INSERTION POINT` inside [`plan_reel`]);
//! - [`build_reel`] renders each gloss to a temp audio file and feeds it to
//!   the same aformat → concat graph as one more input.
//!
//! The planner stays pure either way; only `build_reel` touches a provider.

mod episode;
mod plan;
mod render;

pub use episode::{recap_for_episode, RecapOutput};
pub use plan::{
    plan_reel, RecapWord, ReelPlan, ReelSegment, DEFAULT_REPEAT, REPEAT_GAP_MS,
    WORD_GAP_MS,
};
pub use render::build_reel;
use render::{build_reel_batched, build_reel_filter};

use std::fs;

use std::path::{Path, PathBuf};

// Still the type in these signatures; the SPAWNS go through `crate::proc`.
use std::process::Command;

use crate::condense::{probe_duration_ms, Sidecar};

#[derive(Debug, thiserror::Error)]
pub enum RecapError {
    #[error("failed to read/write {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error(
        "invalid episode id {0:?}: must be a plain file stem (no path \
         separators)"
    )]
    InvalidEpisodeId(String),
    #[error(
        "condensed audio not found at {0}. Ingest the episode before \
         building a recap"
    )]
    AudioNotFound(PathBuf),
    #[error("empty reel plan: nothing to assemble")]
    EmptyPlan,
    #[error("reel segment {index} has a non-positive duration: {segment:?}")]
    InvalidSegment { index: usize, segment: ReelSegment },
    #[error(
        "ffmpeg not found on PATH. Install it (e.g. `brew install ffmpeg`)"
    )]
    FfmpegNotFound,
    #[error("failed to launch ffmpeg: {0}")]
    FfmpegSpawn(#[source] std::io::Error),
    #[error("ffmpeg exited with status {status}: {stderr}")]
    Ffmpeg { status: i32, stderr: String },
}

// ── ffmpeg assembly ──────────────────────────────────────────────────────

#[cfg(test)]
mod tests;
