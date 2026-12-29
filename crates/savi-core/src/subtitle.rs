//! Subtitle parsing: SRT / WebVTT / TTML-DFXP text → time-sorted,
//! tag-stripped cues.
//!
//! Extracted from the daemon's `condense` module (SV-30) because the cloud
//! now parses subtitles too (the show-selector simulation feeds OpenSubtitles
//! files through the analyzer). Std-only, format-tolerant; everything that is
//! condensing *policy* — padding, gap joining, sidecars, ffmpeg — stays in
//! `savi-daemon::condense`.
//!
//! Two grammars live here because real libraries mix them: the cue-block
//! scanner handles SRT and WebVTT, and [`parse_ttml`] handles the XML timed-
//! text family (Netflix ships TTML `.xml` for some episodes of a series and
//! WebVTT for the rest — the show selector met exactly that).

mod blocks;
mod ttml;

use blocks::{
    blocks, collapse_ws, is_metadata_block, parse_timing_line, strip_tags,
};
use ttml::{looks_like_xml, parse_ttml};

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

    // TTML/DFXP is a different grammar entirely (timed `<p>` elements, no
    // `-->`), so it branches before the cue-block scanner. Netflix ships
    // exactly this for some episodes of a series and WebVTT for the rest.
    if looks_like_xml(&normalized) {
        return parse_ttml(&normalized);
    }

    let mut cues: Vec<(i64, i64, String)> = Vec::new();
    for block in blocks(&normalized) {
        if is_metadata_block(block[0]) {
            continue;
        }
        // Lines before the timing line are an SRT counter or VTT cue id —
        // both ignored. A block with no timing line is skipped (stray
        // garbage, orphaned counters).
        let Some(timing_idx) = block.iter().position(|l| l.contains("-->"))
        else {
            continue;
        };
        let (start_ms, end_ms) = parse_timing_line(block[timing_idx])?;
        let text = collapse_ws(
            &block[timing_idx + 1..]
                .iter()
                .map(|l| strip_tags(l))
                .collect::<Vec<_>>()
                .join(" "),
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
        .map(|(index, (start_ms, end_ms, text))| SubtitleLine {
            index,
            start_ms,
            end_ms,
            text,
        })
        .collect())
}

/// Total milliseconds during which anyone is speaking: the cue ranges merged
/// wherever they overlap or touch, silences excluded. This is the speaking
/// speed denominator (words ÷ *speaking* time, not runtime) — deliberately a
/// plain overlap merge, NOT the daemon's condensing merge, whose padding and
/// gap-joining count silence as speech.
pub fn speaking_time_ms(lines: &[SubtitleLine]) -> i64 {
    let mut ranges: Vec<(i64, i64)> =
        lines.iter().map(|l| (l.start_ms, l.end_ms)).collect();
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
mod tests;

/// Strip closed-caption furniture before tokenizing: bracketed and
/// parenthesised annotations (`[risas]`, `(SUSPIRA)`, `[Marcelo]` speaker
/// attributions) and ALL-CAPS speaker labels (`LUPE:`). None of it is
/// dialogue — counting it inflates exposure and known-% with words nobody
/// spoke, and a real CC season carried 490 such annotations. Applied to the
/// simulation corpus only; the player's display text is untouched.
pub fn scrub_cc(text: &str) -> String {
    // Bracketed/parenthesised runs → a space (unclosed ones stay literal,
    // same posture as the subtitle parser's tag stripping).
    let mut unbracketed = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find(['[', '(']) {
        unbracketed.push_str(&rest[..open]);
        unbracketed.push(' ');
        let closer = if rest.as_bytes()[open] == b'[' {
            ']'
        } else {
            ')'
        };
        match rest[open + 1..].find(closer) {
            Some(rel) => rest = &rest[open + 1 + rel + 1..],
            None => break,
        }
    }
    if !rest.is_empty() && !rest.starts_with(['[', '(']) {
        unbracketed.push_str(rest);
    } else if rest.starts_with(['[', '(']) {
        unbracketed.push_str(rest); // the unclosed remainder, kept literal
    }

    // ALL-CAPS speaker labels: a colon-terminated word whose letters are all
    // uppercase, plus any all-caps words directly before it ("TÍA MARTA:").
    // "Dijo: hola" survives — "Dijo" isn't all-caps.
    let all_caps = |word: &str| {
        word.chars().any(char::is_alphabetic)
            && word.chars().filter(|c| c.is_alphabetic()).count() >= 2
            && word.chars().all(|c| c.is_uppercase() || !c.is_alphabetic())
    };
    let mut kept: Vec<&str> = Vec::new();
    for word in unbracketed.split_whitespace() {
        match word.strip_suffix(':') {
            Some(label) if all_caps(label) => {
                while kept.last().is_some_and(|prev| all_caps(prev)) {
                    kept.pop();
                }
            }
            _ => kept.push(word),
        }
    }
    kept.join(" ")
}
