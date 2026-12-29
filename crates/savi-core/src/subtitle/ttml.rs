use super::blocks::parse_timestamp;
use super::{collapse_ws, SubtitleError, SubtitleLine};

pub(super) fn looks_like_xml(text: &str) -> bool {
    let head = text.trim_start();
    head.starts_with("<?xml") || head.starts_with("<tt")
}

/// Ticks per second when the document declares none. TTML's own default is
/// 1, which no real file means; media profiles always declare a rate, so an
/// absent one alongside `t` values is a malformed document — we fall back to
/// the 100 ns tick the IMSC/Netflix profile uses rather than emitting cues
/// that are seven orders of magnitude too long.
const DEFAULT_TICK_RATE: f64 = 10_000_000.0;

pub(super) fn parse_ttml(
    text: &str,
) -> Result<Vec<SubtitleLine>, SubtitleError> {
    let tick_rate = attr_value(text, "ttp:tickRate")
        .or_else(|| attr_value(text, "tickRate"))
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|r| *r > 0.0)
        .unwrap_or(DEFAULT_TICK_RATE);

    let mut cues: Vec<(i64, i64, String)> = Vec::new();
    for element in p_elements(text) {
        let (open_tag, inner) = element;
        let Some(begin) = attr_value(open_tag, "begin") else {
            continue;
        };
        let Some(start_ms) = parse_ttml_time(&begin, tick_rate) else {
            continue;
        };
        let end_ms = match attr_value(open_tag, "end") {
            Some(end) => match parse_ttml_time(&end, tick_rate) {
                Some(ms) => ms,
                None => continue,
            },
            // `dur` is the other spelling: a length, not an instant.
            None => match attr_value(open_tag, "dur")
                .and_then(|d| parse_ttml_time(&d, tick_rate))
            {
                Some(dur) => start_ms + dur,
                None => continue,
            },
        };
        let text = collapse_ws(&decode_entities(&tags_to_spaces(inner)));
        if text.is_empty() || end_ms <= start_ms {
            continue;
        }
        cues.push((start_ms, end_ms, text));
    }

    if cues.is_empty() {
        return Err(SubtitleError::Parse(
            "XML subtitle file has no timed <p> cues — expected TTML/DFXP \
             (Netflix .xml), SRT or WebVTT"
                .into(),
        ));
    }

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

/// Every `<p …>…</p>` as `(open tag, inner content)`. Self-closing `<p/>`
/// carries no text and is skipped.
fn p_elements(text: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(open_at) = find_p_open(rest) {
        let after = &rest[open_at..];
        let Some(gt) = after.find('>') else { break };
        let open_tag = &after[..gt + 1];
        rest = &after[gt + 1..];
        if open_tag.ends_with("/>") {
            continue;
        }
        match rest.find("</p>") {
            Some(close) => {
                out.push((open_tag, &rest[..close]));
                rest = &rest[close + 4..];
            }
            // Unterminated final cue: take what is left, then stop.
            None => {
                out.push((open_tag, rest));
                break;
            }
        }
    }
    out
}

/// Byte offset of the next `<p` element start — `<p ` or `<p>` or `<p/`, so
/// `<pre>`-style names never match.
fn find_p_open(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut from = 0;
    while let Some(rel) = text[from..].find("<p") {
        let at = from + rel;
        match bytes.get(at + 2) {
            Some(b' ' | b'>' | b'/' | b'\t' | b'\n') => return Some(at),
            _ => from = at + 2,
        }
    }
    None
}

/// First `name="value"` (or `name='value'`) in a fragment.
fn attr_value(fragment: &str, name: &str) -> Option<String> {
    let mut from = 0;
    while let Some(rel) = fragment[from..].find(name) {
        let at = from + rel;
        // Must be preceded by whitespace/`<` so `end` doesn't match `dataend`.
        let boundary_ok = at == 0
            || matches!(
                fragment.as_bytes()[at - 1],
                b' ' | b'\t' | b'\n' | b'<' | b'"' | b'\''
            );
        let after = &fragment[at + name.len()..];
        let after_trimmed = after.trim_start();
        if boundary_ok && after_trimmed.starts_with('=') {
            let value_part = after_trimmed[1..].trim_start();
            let quote = value_part.chars().next()?;
            if quote == '"' || quote == '\'' {
                let body = &value_part[1..];
                if let Some(close) = body.find(quote) {
                    return Some(body[..close].to_string());
                }
            }
        }
        from = at + name.len();
    }
    None
}

/// A TTML time expression → milliseconds. Clock (`HH:MM:SS.mmm`) or offset
/// with a metric (`66050000t`, `10s`, `250ms`, `2.5m`, `1h`).
fn parse_ttml_time(value: &str, tick_rate: f64) -> Option<i64> {
    let v = value.trim();
    if v.is_empty() {
        return None;
    }
    if v.contains(':') {
        // Clock form — the same spellings the SRT/VTT parser accepts.
        return parse_timestamp(v, value).ok();
    }
    let split = v
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(v.len());
    let (number, metric) = v.split_at(split);
    let n: f64 = number.parse().ok()?;
    let ms = match metric.trim() {
        "t" => n / tick_rate * 1000.0,
        "h" => n * 3_600_000.0,
        "m" => n * 60_000.0,
        "s" => n * 1000.0,
        "ms" => n,
        // Frames/subframes would need frameRate; nothing we've met uses them.
        _ => return None,
    };
    Some(ms.round() as i64)
}

/// Replace every tag with a SPACE rather than deleting it.
///
/// In TTML a cue's lines are separate `<span>`s joined by `<br/>`, so
/// deleting tags the way the SRT/VTT path does would weld the last word of
/// one line to the first of the next ("cuenta" + "de" → "cuentade"),
/// silently corrupting two lemmas per line break. A spurious space costs
/// nothing: `collapse_ws` folds it away.
fn tags_to_spaces(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(open) = rest.find('<') {
        out.push_str(&rest[..open]);
        out.push(' ');
        match rest[open + 1..].find('>') {
            Some(rel) => rest = &rest[open + 1 + rel + 1..],
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The five predefined XML entities plus numeric character references.
fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        // Entity names are short; a bare `&` in text must survive intact.
        let semi = after.find(';').filter(|i| *i <= 10);
        match semi {
            Some(end) => {
                let name = &after[..end];
                let decoded = match name {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ => name.strip_prefix('#').and_then(|digits| {
                        let code = match digits.strip_prefix(['x', 'X']) {
                            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                            None => digits.parse().ok()?,
                        };
                        char::from_u32(code)
                    }),
                };
                match decoded {
                    Some(c) => {
                        out.push(c);
                        rest = &after[end + 1..];
                    }
                    None => {
                        out.push('&');
                        rest = after;
                    }
                }
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}
