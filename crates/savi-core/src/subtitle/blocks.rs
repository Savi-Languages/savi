use super::SubtitleError;

/// Group non-blank lines into blocks separated by one or more blank lines.
pub(super) fn blocks(text: &str) -> Vec<Vec<&str>> {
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
pub(super) fn is_metadata_block(first_line: &str) -> bool {
    let first = first_line.trim_start();
    ["WEBVTT", "NOTE", "STYLE", "REGION"].iter().any(|kw| {
        first.strip_prefix(kw).is_some_and(|rest| {
            rest.is_empty() || rest.starts_with([' ', '\t'])
        })
    })
}

/// `HH:MM:SS,mmm --> HH:MM:SS.mmm align:start …` → (start_ms, end_ms).
/// Trailing VTT cue settings after the end timestamp are ignored.
pub(super) fn parse_timing_line(
    line: &str,
) -> Result<(i64, i64), SubtitleError> {
    let bad = || SubtitleError::Parse(format!("bad timing line {line:?}"));
    let (start_raw, rest) = line.split_once("-->").ok_or_else(bad)?;
    let end_raw = rest.split_whitespace().next().ok_or_else(bad)?;
    Ok((
        parse_timestamp(start_raw.trim(), line)?,
        parse_timestamp(end_raw, line)?,
    ))
}

/// Accepts `HH:MM:SS.mmm`, `HH:MM:SS,mmm`, and hour-optional `MM:SS.mmm`.
/// Fractional digits beyond three are truncated; a missing fraction is 0.
pub(super) fn parse_timestamp(
    ts: &str,
    context: &str,
) -> Result<i64, SubtitleError> {
    let bad = || {
        SubtitleError::Parse(format!(
            "bad timestamp {ts:?} in timing line {context:?}"
        ))
    };
    let parts: Vec<&str> = ts.split(':').collect();
    let (hours, minutes, secs_part) = match parts.as_slice() {
        [h, m, s] => (
            parse_uint(h).ok_or_else(bad)?,
            parse_uint(m).ok_or_else(bad)?,
            *s,
        ),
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
pub(super) fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(open) = rest.find(['<', '{']) {
        out.push_str(&rest[..open]);
        let closer = if rest.as_bytes()[open] == b'<' {
            '>'
        } else {
            '}'
        };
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
pub(super) fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ── TTML / DFXP ──────────────────────────────────────────────────────────
//
// The XML timed-text family: Netflix sidecars (`.xml`, IMSC/TTML profile),
// DFXP, and TTML proper. Cues are `<p begin= end=>` elements, so nothing in
// the SRT/VTT scanner applies. Hand-rolled like the rest of this module —
// pulling an XML crate into savi-core for one attribute-shaped format isn't
// worth the dependency, and the daemon's std-only posture is deliberate.
