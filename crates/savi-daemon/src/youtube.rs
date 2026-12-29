//! YouTube acquisition: timeline-true audio + the real subtitle track.
//!
//! This is the counterpart to `condense`'s manual (M1 step 6) path. Manual
//! captures are *timeline-suspect by definition* — a late start is a global
//! offset, any pause is drift — which is why manual ingest ships an alignment
//! knob. YouTube has no such problem: `yt-dlp` extracts the full audio stream
//! from t=0 and YouTube's caption timestamps are relative to the same origin,
//! so the audio is **timeline-true by construction**. That is the whole point
//! of this module: it removes the one class of error the manual path can only
//! paper over, and it needs no ASR and no forced alignment (see the design
//! doc's "key technical shortcut").
//!
//! Two invocations of `yt-dlp`, both off the request thread:
//!
//! 1. `-J --skip-download` → metadata: id, title, duration, and which
//!    languages have human-authored vs machine-generated captions.
//! 2. a download pass for the one track [`choose_track`] picked, plus
//!    `-x --audio-format m4a` for the audio.
//!
//! ## Caption trust is a first-class output, not a detail
//!
//! Whisper is not the only way to get bad text. YouTube serves three very
//! different things through one API shape, and conflating them corrupts the
//! bucket model *irreversibly* — word events are append-only, so a polluted
//! import cannot be walked back, only out-voted. Hence [`CaptionTrust`]:
//!
//! - [`CaptionTrust::Human`] — author-uploaded captions. As good as Netflix's;
//!   the default and the only tier accepted without an opt-in.
//! - [`CaptionTrust::Auto`] — YouTube ASR *in the video's own language*. No
//!   punctuation, unreliable segmentation, and for Japanese often word-level
//!   rather than line-level timings, which breaks the
//!   subtitle-spans-drive-everything assumption `condense` rests on. Requires
//!   an explicit opt-in and is recorded in the sidecar.
//! - [`CaptionTrust::AutoTranslated`] — machine translation *of* that ASR into
//!   a language nobody in the video is speaking. [`choose_track`] refuses this
//!   unconditionally: there is no learning use for it, and its text has no
//!   relationship to the audio the learner is about to hear.

mod captions;
mod identity;
mod process;
mod tracks;

use captions::srt_timestamp;
pub use captions::{collapse_rolling_captions, normalize_subtitles, write_srt};
pub use identity::{canonical_url, default_episode_id, extract_video_id};
use process::find_output;
pub use process::{download, download_subtitles_only, fetch, probe};
pub use tracks::{choose_track, parse_metadata};

use std::ffi::OsStr;

use std::path::{Path, PathBuf};

// Still the type in these signatures; the SPAWNS go through `crate::proc`.
use std::process::Command;

use crate::condense::SubtitleLine;

/// How much to trust a caption track's text and timings. Serialized into the
/// sidecar so every downstream consumer (synthesis, ear-time counting) can see
/// what kind of text it is reasoning about.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub enum CaptionTrust {
    /// Author-uploaded captions: exact text, line-level timings.
    Human,
    /// YouTube ASR in the video's own spoken language.
    Auto,
    /// Machine translation of ASR into another language. Never ingested.
    AutoTranslated,
}

impl CaptionTrust {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Human => "human",
            Self::Auto => "auto",
            Self::AutoTranslated => "autoTranslated",
        }
    }
}

/// What `yt-dlp -J` told us about a video, reduced to what ingest needs.
#[derive(Debug, Clone, PartialEq)]
pub struct VideoMeta {
    pub id: String,
    pub title: Option<String>,
    pub duration_ms: Option<i64>,
    /// The video's own spoken language, when YouTube reports one. Used to tell
    /// ASR apart from machine translation.
    pub language: Option<String>,
    /// Language tags under `subtitles` (human-authored).
    pub manual_langs: Vec<String>,
    /// Language tags under `automatic_captions` (ASR + its translations).
    pub auto_langs: Vec<String>,
}

/// The one caption track ingest will download.
#[derive(Debug, Clone, PartialEq)]
pub struct TrackChoice {
    /// The exact tag to hand `--sub-langs` (e.g. `ja`, `es-419`).
    pub lang_tag: String,
    pub trust: CaptionTrust,
}

/// A completed fetch: files on disk plus the provenance ingest must record.
#[derive(Debug, Clone, PartialEq)]
pub struct YoutubeFetch {
    pub audio_path: PathBuf,
    pub subtitle_path: PathBuf,
    pub meta: VideoMeta,
    pub track: TrackChoice,
}

#[derive(Debug, thiserror::Error)]
pub enum YoutubeError {
    #[error("not a YouTube video URL or id: {0:?}")]
    NotAYoutubeUrl(String),
    #[error(
        "yt-dlp not found on PATH. Install it (e.g. `brew install yt-dlp`)"
    )]
    YtDlpNotFound,
    #[error("failed to launch yt-dlp: {0}")]
    Spawn(#[source] std::io::Error),
    #[error("yt-dlp exited with status {status}: {stderr}")]
    YtDlp { status: i32, stderr: String },
    #[error("could not parse yt-dlp metadata: {0}")]
    Metadata(String),
    #[error(
        "no {lang} captions on this video (human: [{manual}], auto: [{auto}]). \
         Transcribe it with the ASR path instead"
    )]
    NoTrack {
        lang: String,
        manual: String,
        auto: String,
    },
    #[error(
        "only auto-generated {lang} captions exist. Pass allowAutoCaptions to \
         accept them \
         (no punctuation, unreliable segmentation, and often word-level \
          timings)"
    )]
    AutoNotAllowed { lang: String },
    #[error(
        "the only {lang} track is machine-TRANSLATED from {from:?} ASR, and \
         refusing it: its text \
         does not match the audio, and importing it would permanently pollute \
          word buckets"
    )]
    TranslatedRefused { lang: String, from: Option<String> },
    #[error("yt-dlp produced no {what} file in {dir}")]
    MissingOutput { what: &'static str, dir: PathBuf },
    #[error("failed to read/write {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
}

// ── URL → canonical form ─────────────────────────────────────────────────

#[cfg(test)]
mod tests;
