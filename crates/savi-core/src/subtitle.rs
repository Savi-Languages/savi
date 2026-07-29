//! Subtitle parsing: SRT/WebVTT text → time-sorted, tag-stripped cues.
//!
//! Extracted from the daemon's `condense` module (SV-30) because the cloud
//! now parses subtitles too (the show-selector simulation feeds OpenSubtitles
//! files through the analyzer). Std-only, format-tolerant; everything that is
//! condensing *policy* — padding, gap joining, sidecars, ffmpeg — stays in
//! `savi-daemon::condense`.

/// One parsed subtitle cue. `index` is the 0-based position in the parsed,
/// time-sorted cue list — NOT the SRT counter, which is unreliable in the
/// wild (missing, duplicated, unordered) and absent from VTT entirely.
#[derive(Debug, Clone, PartialEq)]
pub struct SubtitleLine {
    pub index: usize,
    pub start_ms: i64,
    pub end_ms: i64,
    /// Cue text with inline tags stripped, multi-line cues joined with a
    /// single space, and whitespace collapsed.
    pub text: String,
}

#[derive(Debug, thiserror::Error)]
pub enum SubtitleError {
    #[error("subtitle parse error: {0}")]
    Parse(String),
}

/// Parse SRT or WebVTT text into time-sorted, tag-stripped cues.
///
/// One tolerant parser covers both formats (real-world files mislabel
/// extensions and mix decimal separators): a UTF-8 BOM is stripped, CRLF/CR
/// normalized, `WEBVTT`/`NOTE`/`STYLE`/`REGION` blocks skipped, cue
/// identifiers and SRT counters ignored (indexes are reassigned
/// sequentially), timestamps accept `HH:MM:SS,mmm`, `HH:MM:SS.mmm`, and
/// hour-optional `MM:SS.mmm`, and inline tags (`<i>`, `<c.cls>`, karaoke
/// `<00:00:01.000>`, `{\an8}`) are stripped. Cues that are empty after
/// stripping, or have a non-positive duration, are dropped. A timing line
/// that fails to parse is a loud [`SubtitleError::Parse`] — silently losing
/// lines would corrupt ear-time counting downstream.
pub fn parse_subtitles(text: &str) -> Result<Vec<SubtitleLine>, SubtitleError> {
    let normalized = text
        .strip_prefix('\u{feff}')
        .unwrap_or(text)
        .replace("\r\n", "\n")
        .replace('\r', "\n");

    let mut cues: Vec<(i64, i64, String)> = Vec::new();
    for block in blocks(&normalized) {
        if is_metadata_block(block[0]) {
            continue;
        }
        // Lines before the timing line are an SRT counter or VTT cue id —
        // both ignored. A block with no timing line is skipped (stray
        // garbage, orphaned counters).
        let Some(timing_idx) = block.iter().position(|l| l.contains("-->")) else {
            continue;
        };
        let (start_ms, end_ms) = parse_timing_line(block[timing_idx])?;
        let text = collapse_ws(
            &block[timing_idx + 1..].iter().map(|l| strip_tags(l)).collect::<Vec<_>>().join(" "),
        );
        if text.is_empty() || end_ms <= start_ms {
            continue;
        }
        cues.push((start_ms, end_ms, text));
    }

    // Sort so span merging and the sidecar remap can rely on time order,
    // then assign the canonical 0-based indexes.
    cues.sort_by_key(|c| (c.0, c.1));
    Ok(cues
        .into_iter()
        .enumerate()
        .map(|(index, (start_ms, end_ms, text))| SubtitleLine { index, start_ms, end_ms, text })
        .collect())
}

/// Group non-blank lines into blocks separated by one or more blank lines.
fn blocks(text: &str) -> Vec<Vec<&str>> {
    let mut out = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    for line in text.lines() {
        if line.trim().is_empty() {
            if !current.is_empty() {
                out.push(std::mem::take(&mut current));
            }
        } else {
            current.push(line);
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// VTT header/comment/styling blocks. Keywords must be the whole first word
/// so a cue id that merely starts with the same letters isn't swallowed.
fn is_metadata_block(first_line: &str) -> bool {
    let first = first_line.trim_start();
    ["WEBVTT", "NOTE", "STYLE", "REGION"].iter().any(|kw| {
        first
            .strip_prefix(kw)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with([' ', '\t']))
    })
}

/// `HH:MM:SS,mmm --> HH:MM:SS.mmm align:start …` → (start_ms, end_ms).
/// Trailing VTT cue settings after the end timestamp are ignored.
fn parse_timing_line(line: &str) -> Result<(i64, i64), SubtitleError> {
    let bad = || SubtitleError::Parse(format!("bad timing line {line:?}"));
    let (start_raw, rest) = line.split_once("-->").ok_or_else(bad)?;
    let end_raw = rest.split_whitespace().next().ok_or_else(bad)?;
    Ok((parse_timestamp(start_raw.trim(), line)?, parse_timestamp(end_raw, line)?))
}

/// Accepts `HH:MM:SS.mmm`, `HH:MM:SS,mmm`, and hour-optional `MM:SS.mmm`.
/// Fractional digits beyond three are truncated; a missing fraction is 0.
fn parse_timestamp(ts: &str, context: &str) -> Result<i64, SubtitleError> {
    let bad = || SubtitleError::Parse(format!("bad timestamp {ts:?} in timing line {context:?}"));
    let parts: Vec<&str> = ts.split(':').collect();
    let (hours, minutes, secs_part) = match parts.as_slice() {
        [h, m, s] => (parse_uint(h).ok_or_else(bad)?, parse_uint(m).ok_or_else(bad)?, *s),
        [m, s] => (0, parse_uint(m).ok_or_else(bad)?, *s),
        _ => return Err(bad()),
    };
    let (secs_str, millis) = match secs_part.split_once(['.', ',']) {
        Some((s, frac)) => (s, parse_millis(frac).ok_or_else(bad)?),
        None => (secs_part, 0),
    };
    let seconds = parse_uint(secs_str).ok_or_else(bad)?;
    Ok(((hours * 60 + minutes) * 60 + seconds) * 1000 + millis)
}

fn parse_uint(s: &str) -> Option<i64> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

/// Fractional-seconds digits → milliseconds: "5" → 500, "555" → 555.
fn parse_millis(frac: &str) -> Option<i64> {
    if frac.is_empty() || !frac.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut digits: String = frac.chars().take(3).collect();
    while digits.len() < 3 {
        digits.push('0');
    }
    digits.parse().ok()
}

/// Strip `<…>` runs (`<i>`, `<c.cls>`, `<v Name>`, karaoke `<00:00:01.000>`)
/// and `{…}` runs (ASS overrides like `{\an8}`). An unclosed bracket is kept
/// literally rather than eating the rest of the line.
fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(open) = rest.find(['<', '{']) {
        out.push_str(&rest[..open]);
        let closer = if rest.as_bytes()[open] == b'<' { '>' } else { '}' };
        let after_open = &rest[open + 1..];
        match after_open.find(closer) {
            Some(rel) => rest = &after_open[rel + 1..],
            None => {
                out.push_str(&rest[open..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// Collapse runs of whitespace to single spaces and trim the ends.
fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Total milliseconds during which anyone is speaking: the cue ranges merged
/// wherever they overlap or touch, silences excluded. This is the speaking
/// speed denominator (words ÷ *speaking* time, not runtime) — deliberately a
/// plain overlap merge, NOT the daemon's condensing merge, whose padding and
/// gap-joining count silence as speech.
pub fn speaking_time_ms(lines: &[SubtitleLine]) -> i64 {
    let mut ranges: Vec<(i64, i64)> = lines.iter().map(|l| (l.start_ms, l.end_ms)).collect();
    ranges.sort_unstable();
    let mut total = 0;
    let mut current: Option<(i64, i64)> = None;
    for (start, end) in ranges {
        match current {
            Some((_, cur_end)) if start <= cur_end => {
                current = Some((current.unwrap().0, cur_end.max(end)));
            }
            _ => {
                if let Some((s, e)) = current {
                    total += e - s;
                }
                current = Some((start, end));
            }
        }
    }
    if let Some((s, e)) = current {
        total += e - s;
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_srt_with_crlf_comma_decimals_and_multiline_cues() {
        let srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\nHola\r\nmundo\r\n\r\n\
                   2\r\n00:00:05,250 --> 00:00:06,000\r\n¿Qué tal?\r\n";
        let lines = parse_subtitles(srt).unwrap();
        assert_eq!(
            lines,
            vec![
                SubtitleLine { index: 0, start_ms: 1000, end_ms: 2500, text: "Hola mundo".into() },
                SubtitleLine { index: 1, start_ms: 5250, end_ms: 6000, text: "¿Qué tal?".into() },
            ]
        );
    }

    #[test]
    fn parses_srt_with_bom_and_missing_indexes() {
        let srt = "\u{feff}00:00:01,000 --> 00:00:02,000\nUno\n\n\
                   00:00:03,000 --> 00:00:04,000\nDos\n";
        let lines = parse_subtitles(srt).unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].text, "Uno");
        assert_eq!(lines[0].index, 0);
        assert_eq!(lines[1].text, "Dos");
        assert_eq!(lines[1].index, 1);
    }

    #[test]
    fn parses_vtt_header_notes_styles_ids_and_hour_optional_timestamps() {
        let vtt = "WEBVTT\nKind: captions\nLanguage: es\n\n\
                   NOTE\nA comment block\nstill the comment\n\n\
                   STYLE\n::cue { color: yellow }\n\n\
                   intro\n00:01.000 --> 00:04.500 align:start position:10%\nPrimera línea\n\n\
                   00:01:00.000 --> 00:01:02.000\nSegunda\n";
        let lines = parse_subtitles(vtt).unwrap();
        assert_eq!(
            lines,
            vec![
                SubtitleLine {
                    index: 0,
                    start_ms: 1000,
                    end_ms: 4500,
                    text: "Primera línea".into()
                },
                SubtitleLine { index: 1, start_ms: 60_000, end_ms: 62_000, text: "Segunda".into() },
            ]
        );
    }

    #[test]
    fn strips_inline_tags_and_drops_cues_left_empty() {
        let srt = "1\n00:00:01,000 --> 00:00:02,000\n{\\an8}<i>Señor</i>  <b>López</b>\n\n\
                   2\n00:00:03,000 --> 00:00:04,000\n<c.yellow>¡<00:00:03.500>Vamos!</c>\n\n\
                   3\n00:00:05,000 --> 00:00:06,000\n<i></i>\n";
        let lines = parse_subtitles(srt).unwrap();
        assert_eq!(lines.len(), 2, "the tags-only cue must be dropped");
        assert_eq!(lines[0].text, "Señor López");
        assert_eq!(lines[1].text, "¡Vamos!");
    }

    #[test]
    fn sorts_out_of_order_cues_and_reassigns_indexes() {
        let srt = "2\n00:00:05,000 --> 00:00:06,000\nLater\n\n\
                   1\n00:00:01,000 --> 00:00:02,000\nEarlier\n";
        let lines = parse_subtitles(srt).unwrap();
        assert_eq!(lines[0].text, "Earlier");
        assert_eq!(lines[0].index, 0);
        assert_eq!(lines[1].text, "Later");
        assert_eq!(lines[1].index, 1);
    }

    #[test]
    fn rejects_malformed_timestamps_loudly() {
        let srt = "1\n00:00:oops,000 --> 00:00:02,000\nBad\n";
        let err = parse_subtitles(srt).unwrap_err();
        assert!(matches!(err, SubtitleError::Parse(_)), "got: {err:?}");
    }

    // ── Speaking time ────────────────────────────────────────────────────

    fn cue(index: usize, start_ms: i64, end_ms: i64) -> SubtitleLine {
        SubtitleLine { index, start_ms, end_ms, text: format!("cue {index}") }
    }

    #[test]
    fn speaking_time_sums_disjoint_cues_and_excludes_gaps() {
        // 1s + 2s of speech with a 5s silence between them → 3s, not 8s.
        let ms = speaking_time_ms(&[cue(0, 1000, 2000), cue(1, 7000, 9000)]);
        assert_eq!(ms, 3000);
    }

    #[test]
    fn speaking_time_merges_overlapping_cues() {
        // [1000,3000] and [2000,4000] overlap → one 3s stretch, not 4s.
        let ms = speaking_time_ms(&[cue(0, 1000, 3000), cue(1, 2000, 4000)]);
        assert_eq!(ms, 3000);
    }

    #[test]
    fn speaking_time_contained_cue_does_not_shrink_or_grow_the_range() {
        // A sign cue inside a dialogue cue adds nothing.
        let ms = speaking_time_ms(&[cue(0, 1000, 5000), cue(1, 2000, 3000)]);
        assert_eq!(ms, 4000);
    }

    #[test]
    fn speaking_time_touching_cues_merge_without_double_count() {
        let ms = speaking_time_ms(&[cue(0, 1000, 2000), cue(1, 2000, 3000)]);
        assert_eq!(ms, 2000);
    }

    #[test]
    fn speaking_time_handles_unsorted_input() {
        let ms = speaking_time_ms(&[cue(1, 7000, 9000), cue(0, 1000, 2000)]);
        assert_eq!(ms, 3000);
    }

    #[test]
    fn speaking_time_of_nothing_is_zero() {
        assert_eq!(speaking_time_ms(&[]), 0);
    }
}
