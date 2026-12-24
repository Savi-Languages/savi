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

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
// Still the type in these signatures; the SPAWNS go through `crate::proc`.
use std::process::Command;

use crate::condense::SubtitleLine;

/// Auto-caption cues below this duration are the zero-width "bridge" cues
/// YouTube emits between rolling windows. They carry no new speech and would
/// otherwise each become a keep-span, shredding the condensed audio.
const MIN_AUTO_CUE_MS: i64 = 50;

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

/// Extract the 11-character video id from any common YouTube URL shape, or
/// accept a bare id.
///
/// Everything downstream is built from this id, never from the caller's
/// string: [`canonical_url`] reconstructs the URL we actually hand `yt-dlp`.
/// That is deliberate. The daemon binds loopback, but loopback is not a trust
/// boundary — any local process, and via CSRF any website the user visits, can
/// POST here. Reconstructing from a validated id means caller text can never
/// reach the child process, so it cannot smuggle a `yt-dlp` flag, a
/// `file://`/local path, or a playlist expansion.
pub fn extract_video_id(input: &str) -> Result<String, YoutubeError> {
    let raw = input.trim();
    let bad = || YoutubeError::NotAYoutubeUrl(raw.to_string());
    if raw.is_empty() {
        return Err(bad());
    }
    if is_video_id(raw) {
        return Ok(raw.to_string());
    }

    // Strip scheme, then split host / path / query without a URL crate.
    let after_scheme = raw
        .strip_prefix("https://")
        .or_else(|| raw.strip_prefix("http://"))
        .or_else(|| raw.strip_prefix("//"))
        .unwrap_or(raw);
    let (authority, path_and_query) = match after_scheme.find('/') {
        Some(i) => (&after_scheme[..i], &after_scheme[i + 1..]),
        None => (after_scheme, ""),
    };
    let host = authority.split('@').next_back().unwrap_or(authority);
    let host = host.split(':').next().unwrap_or(host).to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let (path, query) = match path_and_query.split_once('?') {
        Some((p, q)) => (p, q),
        None => (path_and_query, ""),
    };

    let candidate = match host {
        // youtu.be/<id>
        "youtu.be" => path.split('/').next().unwrap_or(""),
        "youtube.com"
        | "m.youtube.com"
        | "music.youtube.com"
        | "youtube-nocookie.com" => {
            let mut segments = path.split('/');
            match segments.next().unwrap_or("") {
                // /watch?v=<id> — `v` is the only param we read; a `list=`
                // alongside it is ignored and `--no-playlist` enforces that.
                "watch" => query_param(query, "v").unwrap_or(""),
                // /shorts/<id>, /embed/<id>, /live/<id>, /v/<id>
                "shorts" | "embed" | "live" | "v" => {
                    segments.next().unwrap_or("")
                }
                _ => "",
            }
        }
        _ => return Err(bad()),
    };

    if is_video_id(candidate) {
        Ok(candidate.to_string())
    } else {
        Err(bad())
    }
}

/// YouTube video ids are exactly 11 chars of `[A-Za-z0-9_-]`.
fn is_video_id(s: &str) -> bool {
    s.len() == 11
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn query_param<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| {
        pair.split_once('=')
            .filter(|(k, _)| *k == key)
            .map(|(_, v)| v)
    })
}

/// The only URL form we ever hand to `yt-dlp`.
pub fn canonical_url(video_id: &str) -> String {
    format!("https://www.youtube.com/watch?v={video_id}")
}

/// A library-safe episode id for a video. Prefixed so it can never begin with
/// `-` (video ids can), which would otherwise read as a flag to any CLI the
/// resulting filename is passed to.
pub fn default_episode_id(video_id: &str) -> String {
    format!("yt-{video_id}")
}

// ── Track selection ──────────────────────────────────────────────────────

/// Pick the caption track for `want`, or explain why none is usable.
///
/// Preference order within a tier: exact tag match, then the shortest tag
/// sharing the base subtag (`ja` beats `ja-Hira`; `es` beats `es-419`) so we
/// land on the plain track rather than a variant. Human captions always beat
/// automatic ones, even when only a variant tag matches.
///
/// `allow_auto` gates [`CaptionTrust::Auto`]. Nothing gates
/// [`CaptionTrust::AutoTranslated`] — it is always refused.
pub fn choose_track(
    meta: &VideoMeta,
    want: &str,
    allow_auto: bool,
) -> Result<TrackChoice, YoutubeError> {
    let want_base = base_lang(want);

    if let Some(tag) = best_tag(&meta.manual_langs, &want_base) {
        return Ok(TrackChoice {
            lang_tag: tag,
            trust: CaptionTrust::Human,
        });
    }

    let Some(tag) = best_tag(&meta.auto_langs, &want_base) else {
        return Err(YoutubeError::NoTrack {
            lang: want_base,
            manual: meta.manual_langs.join(", "),
            auto: meta.auto_langs.join(", "),
        });
    };

    // An automatic track in a language the video is not spoken in is a
    // translation of ASR, not ASR. YouTube offers ~100 of these per video and
    // exposes them identically, so the spoken language is the only signal.
    // When YouTube reports no language at all we cannot tell them apart, so we
    // treat the track as ASR and let `allow_auto` carry the risk — refusing
    // outright would reject legitimate videos with absent metadata.
    if let Some(spoken) = meta.language.as_deref() {
        if base_lang(spoken) != want_base {
            return Err(YoutubeError::TranslatedRefused {
                lang: want_base,
                from: Some(spoken.to_string()),
            });
        }
    }

    if !allow_auto {
        return Err(YoutubeError::AutoNotAllowed { lang: want_base });
    }
    Ok(TrackChoice {
        lang_tag: tag,
        trust: CaptionTrust::Auto,
    })
}

/// Best tag in `tags` whose base subtag is `want_base`: exact match first,
/// then the shortest (then lexicographically first, for determinism).
fn best_tag(tags: &[String], want_base: &str) -> Option<String> {
    let mut matches: Vec<&String> =
        tags.iter().filter(|t| base_lang(t) == want_base).collect();
    matches.sort_by_key(|t| (t.len(), (*t).clone()));
    matches
        .iter()
        .find(|t| t.as_str() == want_base)
        .or(matches.first())
        .map(|t| (*t).clone())
}

/// `ja-JP` → `ja`. Mirrors the daemon's own `normalize_lang`; duplicated
/// rather than shared because that one is private to `lib.rs`.
fn base_lang(tag: &str) -> String {
    tag.split(['-', '_'])
        .next()
        .unwrap_or(tag)
        .trim()
        .to_ascii_lowercase()
}

// ── Auto-caption rolling-window collapse ─────────────────────────────────

/// Collapse YouTube's rolling auto-caption windows into one cue per utterance.
///
/// YouTube ASR captions are not a cue list, they are a teleprompter: each
/// utterance is re-emitted several times as the window scrolls, separated by
/// ~10ms bridge cues, so the same words appear 2-3×. Fed to `condense`
/// unchanged this is doubly wrong — the duplicate text inflates per-lemma
/// ear-time (the exposure counts the whole bucket model rests on), and each
/// bridge cue becomes its own keep-span.
///
/// The collapse walks cues in time order against the last kept cue:
///
/// - identical text → drop, extending the kept cue's end (the window just
///   held still),
/// - kept text is a prefix of the new text → keep only the new **suffix**
///   (the window grew by exactly those words),
/// - new text is a prefix of the kept text → drop (the window shrank),
/// - otherwise → keep as a new cue.
///
/// Cues under [`MIN_AUTO_CUE_MS`] are dropped afterwards, and indexes are
/// reassigned so the result satisfies `SubtitleLine`'s 0-based contract.
/// Only ever applied to [`CaptionTrust::Auto`] tracks: human captions are
/// already one cue per line, and a play with real repeated dialogue
/// ("Hello. Hello?") must keep both.
pub fn collapse_rolling_captions(lines: &[SubtitleLine]) -> Vec<SubtitleLine> {
    let mut kept: Vec<SubtitleLine> = Vec::with_capacity(lines.len());
    // The FULL text of the window the last kept cue came from — NOT that cue's
    // own text, which after a growth step holds only the suffix the window just
    // grew by. Comparing against the cue text loses the prefix, so a second
    // consecutive growth matches none of the three rules below and falls
    // through to the verbatim push — re-emitting the whole accumulated window
    // and double-counting every word in it. That is the exact duplication this
    // function exists to remove, so the window must be tracked separately.
    let mut window = String::new();

    for line in lines {
        let text = line.text.trim();
        if text.is_empty() {
            continue;
        }
        let Some(last) = kept.last_mut() else {
            kept.push(SubtitleLine {
                index: 0,
                text: text.to_string(),
                ..*line
            });
            window = text.to_string();
            continue;
        };

        if window == text {
            last.end_ms = last.end_ms.max(line.end_ms);
            continue;
        }
        if let Some(suffix) = word_suffix_after(&window, text) {
            kept.push(SubtitleLine {
                index: 0,
                text: suffix,
                ..*line
            });
            window = text.to_string();
            continue;
        }
        if word_suffix_after(text, &window).is_some() {
            // The window shrank back to a subset of what we already kept.
            last.end_ms = last.end_ms.max(line.end_ms);
            continue;
        }
        kept.push(SubtitleLine {
            index: 0,
            text: text.to_string(),
            ..*line
        });
        window = text.to_string();
    }

    kept.into_iter()
        .filter(|l| l.end_ms - l.start_ms >= MIN_AUTO_CUE_MS)
        .enumerate()
        .map(|(index, line)| SubtitleLine { index, ..line })
        .collect()
}

/// If `whole` extends `prefix` — same leading text, and the break falls on a
/// word boundary — return the new tail. The boundary check keeps "cat" from
/// being read as a prefix of "catalogue"; scripts without spaces (Japanese,
/// Chinese) have no boundary to find, so any character-level extension counts,
/// which is what YouTube's Japanese ASR windows actually look like.
fn word_suffix_after(prefix: &str, whole: &str) -> Option<String> {
    let rest = whole.strip_prefix(prefix)?;
    if rest.is_empty() {
        return None;
    }
    let boundary_ok = prefix
        .chars()
        .next_back()
        .is_none_or(|c| !c.is_alphanumeric())
        || rest.starts_with(char::is_whitespace)
        || !rest.starts_with(|c: char| c.is_ascii_alphanumeric());
    boundary_ok
        .then(|| rest.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Serialize cues back out as SRT.
///
/// [`collapse_rolling_captions`] works on parsed cues, but `condense` takes a
/// subtitle *file* — so a normalized auto-caption track is written back to
/// disk in this format and handed over like any other. Round-trips through
/// [`crate::condense::parse_subtitles`] exactly (SRT is the simpler of the two
/// formats it accepts, and carries no cue settings to lose).
pub fn write_srt(lines: &[SubtitleLine]) -> String {
    let mut out = String::new();
    for (n, line) in lines.iter().enumerate() {
        out.push_str(&format!(
            "{}\n{} --> {}\n{}\n\n",
            n + 1,
            srt_timestamp(line.start_ms),
            srt_timestamp(line.end_ms),
            line.text,
        ));
    }
    out
}

/// `3_661_005` → `"01:01:01,005"`.
fn srt_timestamp(ms: i64) -> String {
    let ms = ms.max(0);
    let (h, m, s, milli) = (
        ms / 3_600_000,
        (ms / 60_000) % 60,
        (ms / 1000) % 60,
        ms % 1000,
    );
    format!("{h:02}:{m:02}:{s:02},{milli:03}")
}

// ── yt-dlp invocation ────────────────────────────────────────────────────

/// Parse the fields ingest needs out of a `yt-dlp -J` document.
pub fn parse_metadata(json: &str) -> Result<VideoMeta, YoutubeError> {
    let doc: serde_json::Value = serde_json::from_str(json)
        .map_err(|e| YoutubeError::Metadata(format!("invalid JSON: {e}")))?;

    let id = doc
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| YoutubeError::Metadata("no \"id\" field".into()))?
        .to_string();

    // `duration` is seconds and may be int, float, or absent (live streams).
    let duration_ms = doc
        .get("duration")
        .and_then(|v| v.as_f64())
        .filter(|s| s.is_finite() && *s > 0.0)
        .map(|s| (s * 1000.0).round() as i64);

    Ok(VideoMeta {
        id,
        title: doc
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        duration_ms,
        language: doc
            .get("language")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        manual_langs: track_langs(&doc, "subtitles"),
        auto_langs: track_langs(&doc, "automatic_captions"),
    })
}

/// Sorted language tags of a caption map, skipping non-text formats. YouTube
/// lists `live_chat` under `subtitles` on streams; it is not a caption track.
fn track_langs(doc: &serde_json::Value, key: &str) -> Vec<String> {
    let mut langs: Vec<String> = doc
        .get(key)
        .and_then(|v| v.as_object())
        .map(|map| map.keys().filter(|k| *k != "live_chat").cloned().collect())
        .unwrap_or_default();
    langs.sort();
    langs
}

/// `yt-dlp -J --skip-download` for one video.
pub fn probe(video_id: &str) -> Result<VideoMeta, YoutubeError> {
    let mut cmd = crate::proc::tool("yt-dlp");
    cmd.args([
        "-J",
        "--skip-download",
        "--no-playlist",
        "--no-warnings",
        "--",
    ])
    .arg(canonical_url(video_id));
    let stdout = run(cmd)?;
    parse_metadata(&stdout)
}

/// Download the chosen caption track and the audio into `dir`.
///
/// Audio is extracted to m4a — the same container `condense` writes, and the
/// one WebKit will actually play (see the daemon's audio/mp4 content-type
/// fix). Captions come down as WebVTT, which `condense::parse_subtitles`
/// already handles, tags and all.
pub fn download(
    video_id: &str,
    track: &TrackChoice,
    dir: &Path,
) -> Result<(PathBuf, PathBuf), YoutubeError> {
    // Validate the tier before touching the filesystem or the network: a
    // refused track must leave nothing behind.
    let sub_flag = sub_flag_for(track)?;

    std::fs::create_dir_all(dir).map_err(|e| YoutubeError::Io {
        path: dir.to_path_buf(),
        source: e,
    })?;

    let mut cmd = base_download_command(sub_flag, &track.lang_tag, dir);
    cmd.args(["-f", "bestaudio/best", "-x", "--audio-format", "m4a"]);
    finish_download(cmd, video_id)?;

    let audio = find_output(dir, video_id, &["m4a"]).ok_or(
        YoutubeError::MissingOutput {
            what: "audio",
            dir: dir.to_path_buf(),
        },
    )?;
    // yt-dlp names subtitles `<id>.<lang>.vtt` and may normalize the tag, so
    // match on extension rather than reconstructing the name.
    let subtitle = find_output(dir, video_id, &["vtt", "srt"]).ok_or(
        YoutubeError::MissingOutput {
            what: "subtitle",
            dir: dir.to_path_buf(),
        },
    )?;
    Ok((audio, subtitle))
}

/// Download only the caption track — no audio, no video.
///
/// Useful for inspecting what a video's captions actually look like before
/// committing to a multi-megabyte fetch, and for testing the normalization path
/// against live YouTube ASR without pulling audio.
pub fn download_subtitles_only(
    video_id: &str,
    track: &TrackChoice,
    dir: &Path,
) -> Result<PathBuf, YoutubeError> {
    let sub_flag = sub_flag_for(track)?;
    std::fs::create_dir_all(dir).map_err(|e| YoutubeError::Io {
        path: dir.to_path_buf(),
        source: e,
    })?;

    let mut cmd = base_download_command(sub_flag, &track.lang_tag, dir);
    cmd.arg("--skip-download");
    finish_download(cmd, video_id)?;

    find_output(dir, video_id, &["vtt", "srt"]).ok_or(
        YoutubeError::MissingOutput {
            what: "subtitle",
            dir: dir.to_path_buf(),
        },
    )
}

/// The `--write-subs` / `--write-auto-subs` flag for a tier. Asking for exactly
/// one kind means yt-dlp cannot quietly substitute the other and hand us text
/// at a trust tier we did not choose.
fn sub_flag_for(track: &TrackChoice) -> Result<&'static str, YoutubeError> {
    match track.trust {
        CaptionTrust::Human => Ok("--write-subs"),
        CaptionTrust::Auto => Ok("--write-auto-subs"),
        CaptionTrust::AutoTranslated => Err(YoutubeError::TranslatedRefused {
            lang: track.lang_tag.clone(),
            from: None,
        }),
    }
}

/// Flags common to every download: one video, one caption track, output named
/// by video id under `dir`.
fn base_download_command(
    sub_flag: &str,
    lang_tag: &str,
    dir: &Path,
) -> Command {
    let mut cmd = crate::proc::tool("yt-dlp");
    cmd.args(["--no-playlist", "--no-warnings", "--no-progress"])
        .args([
            sub_flag,
            "--sub-format",
            "vtt/best",
            "--sub-langs",
            lang_tag,
        ])
        .arg("-o")
        .arg(dir.join("%(id)s.%(ext)s"));
    cmd
}

/// Append the URL terminator + canonical URL and run. Kept separate so the URL
/// is always last and always built from the validated id.
fn finish_download(
    mut cmd: Command,
    video_id: &str,
) -> Result<(), YoutubeError> {
    cmd.arg("--").arg(canonical_url(video_id));
    run(cmd).map(|_| ())
}

/// First file in `dir` named `<video_id>…` with one of `exts`.
fn find_output(dir: &Path, video_id: &str, exts: &[&str]) -> Option<PathBuf> {
    let mut hits: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(OsStr::to_str)
                .is_some_and(|n| n.starts_with(video_id))
                && p.extension().and_then(OsStr::to_str).is_some_and(|e| {
                    exts.iter().any(|w| w.eq_ignore_ascii_case(e))
                })
        })
        .collect();
    hits.sort();
    hits.into_iter().next()
}

/// The subtitle file `condense` should actually read.
///
/// Human tracks pass through untouched — whatever the author uploaded is the
/// best text available, and rewriting it could only lose something. Auto
/// tracks are parsed, run through [`collapse_rolling_captions`], and written
/// back beside the original as `<stem>.collapsed.srt`, leaving the raw
/// download in place for comparison.
///
/// Returns the path to use and how many cues the collapse removed (0 for
/// human tracks) so the caller can report the reduction.
pub fn normalize_subtitles(
    subtitle_path: &Path,
    trust: CaptionTrust,
) -> Result<(PathBuf, usize), YoutubeError> {
    if trust != CaptionTrust::Auto {
        return Ok((subtitle_path.to_path_buf(), 0));
    }

    let raw = std::fs::read(subtitle_path).map_err(|e| YoutubeError::Io {
        path: subtitle_path.to_path_buf(),
        source: e,
    })?;
    let parsed =
        crate::condense::parse_subtitles(&String::from_utf8_lossy(&raw))
            .map_err(|e| {
                YoutubeError::Metadata(format!("subtitle parse: {e}"))
            })?;
    let collapsed = collapse_rolling_captions(&parsed);
    let removed = parsed.len().saturating_sub(collapsed.len());

    let out = subtitle_path.with_extension("collapsed.srt");
    std::fs::write(&out, write_srt(&collapsed)).map_err(|e| {
        YoutubeError::Io {
            path: out.clone(),
            source: e,
        }
    })?;
    Ok((out, removed))
}

/// Probe, choose a track, then download. The blocking whole — callers run it
/// on a blocking thread.
pub fn fetch(
    video_id: &str,
    want_lang: &str,
    allow_auto: bool,
    dir: &Path,
) -> Result<YoutubeFetch, YoutubeError> {
    let meta = probe(video_id)?;
    let track = choose_track(&meta, want_lang, allow_auto)?;
    let (audio_path, subtitle_path) = download(video_id, &track, dir)?;
    Ok(YoutubeFetch {
        audio_path,
        subtitle_path,
        meta,
        track,
    })
}

fn run(mut cmd: Command) -> Result<String, YoutubeError> {
    let output = cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            YoutubeError::YtDlpNotFound
        } else {
            YoutubeError::Spawn(e)
        }
    })?;
    if !output.status.success() {
        return Err(YoutubeError::YtDlp {
            status: output.status.code().unwrap_or(-1),
            stderr: tail(&String::from_utf8_lossy(&output.stderr)),
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// yt-dlp stderr can be long; the cause is at the end.
fn tail(stderr: &str) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;

    // ── URL parsing ──────────────────────────────────────────────────────

    #[test]
    fn extracts_id_from_every_common_url_shape() {
        for input in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "http://youtube.com/watch?v=dQw4w9WgXcQ",
            "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/live/dQw4w9WgXcQ",
            "https://www.youtube.com/embed/dQw4w9WgXcQ",
            "https://www.youtube.com/v/dQw4w9WgXcQ",
            "www.youtube.com/watch?v=dQw4w9WgXcQ",
            "dQw4w9WgXcQ",
            "  https://www.youtube.com/watch?v=dQw4w9WgXcQ  ",
        ] {
            assert_eq!(
                extract_video_id(input).unwrap(),
                "dQw4w9WgXcQ",
                "input: {input}"
            );
        }
    }

    #[test]
    fn reads_v_param_regardless_of_position_and_ignores_playlist() {
        let id = extract_video_id(concat!(
            "https://www.youtube.com/watch",
            "?list=PLabc&v=dQw4w9WgXcQ&index=3&t=42s"
        ))
        .unwrap();
        assert_eq!(id, "dQw4w9WgXcQ", "`v` must be found after other params");
    }

    #[test]
    fn keeps_ids_with_leading_dash_but_never_lets_them_start_a_filename() {
        // Real video ids can begin with `-`, which would read as a flag.
        let id = extract_video_id("https://youtu.be/-wtIMTCHWuI").unwrap();
        assert_eq!(id, "-wtIMTCHWuI");
        assert_eq!(default_episode_id(&id), "yt--wtIMTCHWuI");
        assert!(!default_episode_id(&id).starts_with('-'));
    }

    #[test]
    fn rejects_non_youtube_and_malformed_inputs() {
        for input in [
            "",
            "   ",
            "https://vimeo.com/watch?v=dQw4w9WgXcQ",
            "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
            "https://www.youtube.com/watch?v=tooshort",
            "https://www.youtube.com/watch?v=waaaaaaaaaaytoolong",
            "https://www.youtube.com/playlist?list=PLabc",
            "https://www.youtube.com/@channel",
            "https://youtu.be/",
            "dQw4w9WgXc",   // 10 chars
            "dQw4w9WgXcQ!", // invalid char
            "--write-subs",
            "file:///etc/passwd",
            "https://evil.com/?x=https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        ] {
            assert!(
                matches!(
                    extract_video_id(input),
                    Err(YoutubeError::NotAYoutubeUrl(_))
                ),
                "should reject: {input:?}"
            );
        }
    }

    #[test]
    fn a_lookalike_host_cannot_impersonate_youtube() {
        // `youtube.com.evil.test` must not match, and credentials in the
        // authority must not let `youtube.com` appear in the userinfo.
        assert!(extract_video_id(
            "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ"
        )
        .is_err());
        assert_eq!(
            extract_video_id(
                "https://youtube.com@evil.test/watch?v=dQw4w9WgXcQ"
            )
            .ok(),
            None,
            "userinfo host must be the part after @"
        );
    }

    #[test]
    fn canonical_url_is_built_from_the_id_alone() {
        assert_eq!(
            canonical_url("dQw4w9WgXcQ"),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        );
    }

    // ── Metadata parsing ─────────────────────────────────────────────────

    fn meta_json() -> &'static str {
        concat!(
            r#"{"#,
            "\n",
            r#"            "id": "abc12345678","#,
            "\n",
            r#"            "title": "Nihongo no Ressun","#,
            "\n",
            r#"            "duration": 1234.5,"#,
            "\n",
            r#"            "language": "ja","#,
            "\n",
            r#"            "subtitles": { "ja": [{"ext": "vtt"}], "en": "#,
            r#"[{"ext": "vtt"}], "live_chat": [] },"#,
            "\n",
            r#"            "automatic_captions": { "ja": [{"ext": "vtt"}], "#,
            r#""fr": [{"ext": "vtt"}] }"#,
            "\n",
            r#"        }"#,
        )
    }

    #[test]
    fn parses_metadata_fields_and_sorts_track_langs() {
        let meta = parse_metadata(meta_json()).unwrap();
        assert_eq!(meta.id, "abc12345678");
        assert_eq!(meta.title.as_deref(), Some("Nihongo no Ressun"));
        assert_eq!(meta.duration_ms, Some(1_234_500));
        assert_eq!(meta.language.as_deref(), Some("ja"));
        assert_eq!(
            meta.manual_langs,
            vec!["en", "ja"],
            "sorted, live_chat dropped"
        );
        assert_eq!(meta.auto_langs, vec!["fr", "ja"]);
    }

    #[test]
    fn metadata_tolerates_absent_optional_fields() {
        let meta = parse_metadata(r#"{"id": "abc12345678"}"#).unwrap();
        assert_eq!(meta.title, None);
        assert_eq!(meta.duration_ms, None, "live streams have no duration");
        assert_eq!(meta.language, None);
        assert!(meta.manual_langs.is_empty() && meta.auto_langs.is_empty());
    }

    #[test]
    fn metadata_requires_an_id_and_rejects_junk() {
        assert!(matches!(
            parse_metadata("{}"),
            Err(YoutubeError::Metadata(_))
        ));
        assert!(matches!(
            parse_metadata("not json"),
            Err(YoutubeError::Metadata(_))
        ));
    }

    #[test]
    fn zero_and_negative_durations_are_treated_as_absent() {
        for d in ["0", "-1", "null"] {
            let json = format!(r#"{{"id": "abc12345678", "duration": {d}}}"#);
            assert_eq!(
                parse_metadata(&json).unwrap().duration_ms,
                None,
                "duration {d}"
            );
        }
    }

    // ── Track selection ──────────────────────────────────────────────────

    fn meta_with(
        language: Option<&str>,
        manual: &[&str],
        auto: &[&str],
    ) -> VideoMeta {
        VideoMeta {
            id: "abc12345678".into(),
            title: None,
            duration_ms: None,
            language: language.map(str::to_string),
            manual_langs: manual.iter().map(|s| s.to_string()).collect(),
            auto_langs: auto.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn prefers_human_captions() {
        let meta = meta_with(Some("ja"), &["ja"], &["ja"]);
        let choice = choose_track(&meta, "ja", true).unwrap();
        assert_eq!(
            choice,
            TrackChoice {
                lang_tag: "ja".into(),
                trust: CaptionTrust::Human
            }
        );
    }

    #[test]
    fn human_variant_beats_an_exact_auto_match() {
        // Human `ja-JP` is better data than auto `ja`, tier before tag.
        let meta = meta_with(Some("ja"), &["ja-JP"], &["ja"]);
        let choice = choose_track(&meta, "ja", true).unwrap();
        assert_eq!(choice.trust, CaptionTrust::Human);
        assert_eq!(choice.lang_tag, "ja-JP");
    }

    #[test]
    fn picks_the_plain_tag_over_variants_within_a_tier() {
        let meta = meta_with(Some("es"), &["es-419", "es", "es-ES"], &[]);
        assert_eq!(choose_track(&meta, "es", false).unwrap().lang_tag, "es");
    }

    #[test]
    fn falls_back_to_the_shortest_variant_when_no_exact_tag_exists() {
        let meta = meta_with(Some("es"), &["es-419", "es-ES"], &[]);
        assert_eq!(
            choose_track(&meta, "es", false).unwrap().lang_tag,
            "es-ES",
            "shortest, then lexical"
        );
    }

    #[test]
    fn matches_a_requested_variant_tag_by_base_language() {
        let meta = meta_with(Some("ja"), &["ja"], &[]);
        assert_eq!(choose_track(&meta, "ja-JP", false).unwrap().lang_tag, "ja");
    }

    #[test]
    fn auto_captions_need_an_explicit_opt_in() {
        let meta = meta_with(Some("ja"), &[], &["ja"]);
        let err = choose_track(&meta, "ja", false).unwrap_err();
        assert!(
            matches!(err, YoutubeError::AutoNotAllowed { .. }),
            "got: {err:?}"
        );

        let choice = choose_track(&meta, "ja", true).unwrap();
        assert_eq!(choice.trust, CaptionTrust::Auto);
    }

    #[test]
    fn machine_translated_tracks_are_refused_even_with_the_opt_in() {
        // An English video offering "Japanese (auto-generated)" is offering a
        // translation of English ASR. Its text never matches the audio.
        let meta = meta_with(Some("en"), &[], &["en", "ja"]);
        let err = choose_track(&meta, "ja", true).unwrap_err();
        match err {
            YoutubeError::TranslatedRefused { ref lang, ref from } => {
                assert_eq!(lang, "ja");
                assert_eq!(from.as_deref(), Some("en"));
            }
            other => panic!("expected TranslatedRefused, got: {other:?}"),
        }
    }

    #[test]
    fn a_human_track_is_still_accepted_in_a_foreign_language_video() {
        // Author-uploaded Japanese subs on an English video are a real
        // translation done by a human — not the ASR-translation trap.
        let meta = meta_with(Some("en"), &["ja"], &["en", "ja"]);
        assert_eq!(
            choose_track(&meta, "ja", false).unwrap().trust,
            CaptionTrust::Human
        );
    }

    #[test]
    fn unknown_spoken_language_lets_auto_through_under_the_opt_in() {
        let meta = meta_with(None, &[], &["ja"]);
        assert!(
            choose_track(&meta, "ja", false).is_err(),
            "still needs the opt-in"
        );
        assert_eq!(
            choose_track(&meta, "ja", true).unwrap().trust,
            CaptionTrust::Auto
        );
    }

    #[test]
    fn no_track_at_all_names_what_was_available() {
        let meta = meta_with(Some("en"), &["en"], &["en"]);
        let err = choose_track(&meta, "ja", true).unwrap_err();
        let message = err.to_string();
        assert!(matches!(err, YoutubeError::NoTrack { .. }), "got: {err:?}");
        assert!(message.contains("human: [en]"), "message was: {message}");
        assert!(
            message.contains("ASR path"),
            "should point at the fallback: {message}"
        );
    }

    // ── Rolling-window collapse ──────────────────────────────────────────

    fn cue(start_ms: i64, end_ms: i64, text: &str) -> SubtitleLine {
        SubtitleLine {
            index: 0,
            start_ms,
            end_ms,
            text: text.into(),
        }
    }

    fn texts(lines: &[SubtitleLine]) -> Vec<&str> {
        lines.iter().map(|l| l.text.as_str()).collect()
    }

    #[test]
    fn collapse_keeps_only_new_words_from_a_growing_window() {
        // The shape YouTube actually emits: bridge cue, then the window grows.
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 3000, "hello world"),
            cue(3000, 3010, "hello world"),
            cue(3010, 5000, "hello world this is next"),
        ]);
        assert_eq!(texts(&collapsed), vec!["hello world", "this is next"]);
    }

    #[test]
    fn collapse_folds_a_window_that_grows_across_three_cues() {
        // No bridge cue between growth steps — the shape the other fixtures
        // never hit, because their sub-MIN_AUTO_CUE_MS exact repeat happened to
        // keep the accumulated window in the comparison slot.
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 3000, "hello world"),
            cue(3010, 5000, "hello world this is next"),
            cue(5010, 7000, "hello world this is next indeed"),
        ]);
        assert_eq!(
            texts(&collapsed),
            vec!["hello world", "this is next", "indeed"]
        );
    }

    #[test]
    fn collapse_folds_a_japanese_window_that_grows_across_three_cues() {
        // Japanese ASR grows character-by-character with no bridge cue, so this
        // is the common case rather than the corner one.
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 3000, "こんにちは"),
            cue(3008, 5000, "こんにちは元気"),
            cue(5008, 7000, "こんにちは元気ですか"),
        ]);
        assert_eq!(texts(&collapsed), vec!["こんにちは", "元気", "ですか"]);
    }

    #[test]
    fn collapse_drops_exact_repeats_and_extends_the_kept_cue() {
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 2000, "same"),
            cue(2000, 4000, "same"),
        ]);
        assert_eq!(texts(&collapsed), vec!["same"]);
        assert_eq!(
            collapsed[0].end_ms, 4000,
            "the kept cue absorbs the repeat's end"
        );
    }

    #[test]
    fn collapse_drops_a_shrinking_window() {
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 3000, "hello world again"),
            cue(3000, 4000, "hello world"),
        ]);
        assert_eq!(texts(&collapsed), vec!["hello world again"]);
    }

    #[test]
    fn collapse_removes_zero_width_bridge_cues() {
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 1005, "blip"),
            cue(2000, 4000, "real line"),
        ]);
        assert_eq!(
            texts(&collapsed),
            vec!["real line"],
            "5ms cue is a bridge, not speech"
        );
    }

    #[test]
    fn collapse_reassigns_contiguous_zero_based_indexes() {
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 3000, "one"),
            cue(3000, 3005, "one"),
            cue(4000, 6000, "two"),
            cue(7000, 9000, "three"),
        ]);
        assert_eq!(
            collapsed.iter().map(|l| l.index).collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
    }

    #[test]
    fn collapse_respects_word_boundaries() {
        // "cat" must not be treated as a prefix of "catalogue" — that would
        // silently rewrite the line to "alogue".
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 3000, "cat"),
            cue(3000, 5000, "catalogue"),
        ]);
        assert_eq!(texts(&collapsed), vec!["cat", "catalogue"]);
    }

    #[test]
    fn collapse_handles_japanese_windows_without_spaces() {
        // Japanese ASR has no word boundaries to find, so a character-level
        // extension is the growing window.
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 3000, "こんにちは"),
            cue(3000, 3008, "こんにちは"),
            cue(3008, 5000, "こんにちは元気ですか"),
        ]);
        assert_eq!(texts(&collapsed), vec!["こんにちは", "元気ですか"]);
    }

    #[test]
    fn collapse_keeps_genuinely_repeated_dialogue_that_is_not_adjacent() {
        // "Hello" … something else … "Hello" must survive as two exposures.
        let collapsed = collapse_rolling_captions(&[
            cue(1000, 2000, "hello"),
            cue(3000, 4000, "is anyone there"),
            cue(5000, 6000, "hello"),
        ]);
        assert_eq!(
            texts(&collapsed),
            vec!["hello", "is anyone there", "hello"]
        );
    }

    #[test]
    fn collapse_of_an_empty_or_blank_list_is_empty() {
        assert!(collapse_rolling_captions(&[]).is_empty());
        let blank = [cue(1000, 2000, "   ")];
        assert!(collapse_rolling_captions(&blank).is_empty());
    }

    #[test]
    fn collapse_is_idempotent() {
        let once = collapse_rolling_captions(&[
            cue(1000, 3000, "hello world"),
            cue(3000, 3010, "hello world"),
            cue(3010, 5000, "hello world this is next"),
        ]);
        let twice = collapse_rolling_captions(&once);
        assert_eq!(
            once, twice,
            "collapsing already-collapsed cues must change nothing"
        );
    }

    // ── Trust tier ───────────────────────────────────────────────────────

    #[test]
    fn caption_trust_serializes_as_the_documented_strings() {
        for (trust, expected) in [
            (CaptionTrust::Human, "human"),
            (CaptionTrust::Auto, "auto"),
            (CaptionTrust::AutoTranslated, "autoTranslated"),
        ] {
            assert_eq!(
                serde_json::to_string(&trust).unwrap(),
                format!("\"{expected}\"")
            );
            assert_eq!(trust.as_str(), expected);
            let back: CaptionTrust =
                serde_json::from_str(&format!("\"{expected}\"")).unwrap();
            assert_eq!(back, trust);
        }
    }

    #[test]
    fn download_refuses_a_translated_track_before_spawning_yt_dlp() {
        let track = TrackChoice {
            lang_tag: "ja".into(),
            trust: CaptionTrust::AutoTranslated,
        };
        let err = download(
            "dQw4w9WgXcQ",
            &track,
            Path::new("/nonexistent-savi-test"),
        )
        .unwrap_err();
        assert!(
            matches!(err, YoutubeError::TranslatedRefused { .. }),
            "got: {err:?}"
        );
    }

    // ── SRT writing / normalization ──────────────────────────────────────

    #[test]
    fn srt_timestamps_are_zero_padded_with_comma_decimals() {
        assert_eq!(srt_timestamp(0), "00:00:00,000");
        assert_eq!(srt_timestamp(1005), "00:00:01,005");
        assert_eq!(srt_timestamp(3_661_005), "01:01:01,005");
        assert_eq!(
            srt_timestamp(-5),
            "00:00:00,000",
            "negatives clamp, never underflow"
        );
    }

    #[test]
    fn written_srt_round_trips_through_the_condense_parser() {
        let lines = vec![
            cue(1000, 2500, "こんにちは"),
            cue(5250, 6000, "¿Qué tal?"),
            cue(3_600_000, 3_601_000, "an hour in"),
        ];
        let reparsed =
            crate::condense::parse_subtitles(&write_srt(&lines)).unwrap();
        assert_eq!(reparsed.len(), 3);
        for (original, back) in lines.iter().zip(&reparsed) {
            assert_eq!(back.start_ms, original.start_ms);
            assert_eq!(back.end_ms, original.end_ms);
            assert_eq!(back.text, original.text);
        }
    }

    #[test]
    fn normalize_passes_human_tracks_through_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.ja.vtt");
        std::fs::write(
            &path,
            "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n",
        )
        .unwrap();

        let (used, removed) =
            normalize_subtitles(&path, CaptionTrust::Human).unwrap();
        assert_eq!(used, path, "human captions are used as downloaded");
        assert_eq!(removed, 0);
        assert!(
            !dir.path().join("x.ja.collapsed.srt").exists(),
            "nothing rewritten"
        );
    }

    #[test]
    fn normalize_collapses_auto_tracks_into_a_sibling_srt() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.ja.vtt");
        // The rolling-window shape, with a 10ms bridge cue in the middle.
        std::fs::write(
            &path,
            "WEBVTT\n\n\
             00:00:01.000 --> 00:00:03.000\nhello world\n\n\
             00:00:03.000 --> 00:00:03.010\nhello world\n\n\
             00:00:03.010 --> 00:00:05.000\nhello world this is next\n",
        )
        .unwrap();

        let (used, removed) =
            normalize_subtitles(&path, CaptionTrust::Auto).unwrap();
        assert_eq!(used, dir.path().join("x.ja.collapsed.srt"));
        assert_eq!(removed, 1, "3 raw cues collapse to 2");
        assert!(path.exists(), "the raw download is kept alongside");

        let collapsed = crate::condense::parse_subtitles(
            &std::fs::read_to_string(&used).unwrap(),
        )
        .unwrap();
        assert_eq!(texts(&collapsed), vec!["hello world", "this is next"]);
    }

    #[test]
    fn normalize_reports_a_missing_file_rather_than_panicking() {
        let err = normalize_subtitles(
            Path::new("/no/such/subs.vtt"),
            CaptionTrust::Auto,
        )
        .unwrap_err();
        assert!(matches!(err, YoutubeError::Io { .. }), "got: {err:?}");
    }

    // ── Output discovery ─────────────────────────────────────────────────

    #[test]
    fn find_output_matches_by_prefix_and_extension() {
        let dir = tempfile::tempdir().unwrap();
        let id = "abc12345678";
        for name in [
            "abc12345678.m4a",
            "abc12345678.ja.vtt",
            "abc12345678.webm",
            "other.m4a",
        ] {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        assert_eq!(
            find_output(dir.path(), id, &["m4a"]).unwrap(),
            dir.path().join("abc12345678.m4a")
        );
        assert_eq!(
            find_output(dir.path(), id, &["vtt", "srt"]).unwrap(),
            dir.path().join("abc12345678.ja.vtt")
        );
        assert_eq!(find_output(dir.path(), id, &["mp3"]), None);
    }
}
