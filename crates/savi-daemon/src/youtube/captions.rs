use super::*;

/// Auto-caption cues below this duration are the zero-width "bridge" cues
/// YouTube emits between rolling windows. They carry no new speech and would
/// otherwise each become a keep-span, shredding the condensed audio.
const MIN_AUTO_CUE_MS: i64 = 50;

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
pub(super) fn srt_timestamp(ms: i64) -> String {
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
