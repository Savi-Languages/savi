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
        first.strip_prefix(kw).is_some_and(|rest| {
            rest.is_empty() || rest.starts_with([' ', '\t'])
        })
    })
}

/// `HH:MM:SS,mmm --> HH:MM:SS.mmm align:start …` → (start_ms, end_ms).
/// Trailing VTT cue settings after the end timestamp are ignored.
fn parse_timing_line(line: &str) -> Result<(i64, i64), SubtitleError> {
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
fn parse_timestamp(ts: &str, context: &str) -> Result<i64, SubtitleError> {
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
fn strip_tags(s: &str) -> String {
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
fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ── TTML / DFXP ──────────────────────────────────────────────────────────
//
// The XML timed-text family: Netflix sidecars (`.xml`, IMSC/TTML profile),
// DFXP, and TTML proper. Cues are `<p begin= end=>` elements, so nothing in
// the SRT/VTT scanner applies. Hand-rolled like the rest of this module —
// pulling an XML crate into savi-core for one attribute-shaped format isn't
// worth the dependency, and the daemon's std-only posture is deliberate.

fn looks_like_xml(text: &str) -> bool {
    let head = text.trim_start();
    head.starts_with("<?xml") || head.starts_with("<tt")
}

/// Ticks per second when the document declares none. TTML's own default is
/// 1, which no real file means; media profiles always declare a rate, so an
/// absent one alongside `t` values is a malformed document — we fall back to
/// the 100 ns tick the IMSC/Netflix profile uses rather than emitting cues
/// that are seven orders of magnitude too long.
const DEFAULT_TICK_RATE: f64 = 10_000_000.0;

fn parse_ttml(text: &str) -> Result<Vec<SubtitleLine>, SubtitleError> {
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
                SubtitleLine {
                    index: 0,
                    start_ms: 1000,
                    end_ms: 2500,
                    text: "Hola mundo".into()
                },
                SubtitleLine {
                    index: 1,
                    start_ms: 5250,
                    end_ms: 6000,
                    text: "¿Qué tal?".into()
                },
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
                   intro\n00:01.000 --> 00:04.500 align:start position:10%\
                   \nPrimera línea\n\n\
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
                SubtitleLine {
                    index: 1,
                    start_ms: 60_000,
                    end_ms: 62_000,
                    text: "Segunda".into()
                },
            ]
        );
    }

    #[test]
    fn strips_inline_tags_and_drops_cues_left_empty() {
        let srt = "1\n00:00:01,000 --> 00:00:02,000\
                   \n{\\an8}<i>Señor</i>  <b>López</b>\n\n\
                   2\n00:00:03,000 --> 00:00:04,000\
                   \n<c.yellow>¡<00:00:03.500>Vamos!</c>\n\n\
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

    // ── TTML / DFXP (Netflix .xml) ───────────────────────────────────────

    /// Verbatim shape of a Netflix `es[cc].xml` sidecar: tick timing against
    /// `ttp:tickRate`, styled spans, `<br/>` line breaks.
    const NETFLIX_TTML: &str = concat!(
        r#"<?xml version="1.0" encoding="utf-8"?>"#,
        "\n",
        r#"<tt xmlns="http://www.w3.org/ns/ttml" "#,
        r#"xmlns:ttp="http://www.w3.org/ns/ttml#parameter" "#,
        r#"ttp:tickRate="10000000" ttp:timeBase="media" xml:lang="es">"#,
        "\n",
        r#"<head>"#,
        "\n",
        r#"<metadata nttm:movieID="80220473"/>"#,
        "\n",
        r#"<styling><style xml:id="style1" tts:color="white"/></styling>"#,
        "\n",
        r#"</head>"#,
        "\n",
        r#"<body><div>"#,
        "\n",
        r#"<p xml:id="subtitle1" begin="66050000t" end="90450000t" "#,
        r#"region="region0"><span style="style1">Entonces ya somos "#,
        r#"amigas.</span></p>"#,
        "\n",
        r#"<p xml:id="subtitle3" begin="109250000t" end="138450000t" "#,
        r#"region="region0"><span style="style1">Es buenísimo porque me di "#,
        r#"cuenta</span><br/><span style="style1">de que sos importante "#,
        r#"para Go!,</span></p>"#,
        "\n",
        r#"</div></body>"#,
        "\n",
        r#"</tt>"#,
        "\n",
    );

    #[test]
    fn parses_netflix_tick_timed_ttml() {
        let lines = parse_subtitles(NETFLIX_TTML).unwrap();
        assert_eq!(lines.len(), 2, "got: {lines:?}");
        // 66050000 ticks ÷ 10_000_000 ticks/s = 6.605s.
        assert_eq!(lines[0].start_ms, 6605);
        assert_eq!(lines[0].end_ms, 9045);
        assert_eq!(lines[0].text, "Entonces ya somos amigas.");
        assert_eq!(lines[0].index, 0);
    }

    #[test]
    fn ttml_line_breaks_do_not_glue_words_together() {
        // `<br/>` between spans is a WORD boundary. Stripping it like an
        // inline tag would yield "cuentade", costing both words a lemma.
        let lines = parse_subtitles(NETFLIX_TTML).unwrap();
        assert_eq!(
            lines[1].text,
            "Es buenísimo porque me di cuenta de que sos importante para Go!,"
        );
    }

    #[test]
    fn parses_clock_timed_ttml_and_dur_form() {
        // The other two timing spellings in the wild: clock values, and `dur`
        // instead of `end`.
        let ttml = r#"<?xml version="1.0"?>
<tt xmlns="http://www.w3.org/ns/ttml"><body><div>
<p begin="00:00:01.500" end="00:00:03.000">Hola</p>
<p begin="00:00:05.000" dur="00:00:02.250">Adiós</p>
<p begin="10s" end="12.5s">Fin</p>
</div></body></tt>"#;
        let lines = parse_subtitles(ttml).unwrap();
        assert_eq!(lines.len(), 3, "got: {lines:?}");
        assert_eq!((lines[0].start_ms, lines[0].end_ms), (1500, 3000));
        assert_eq!(
            (lines[1].start_ms, lines[1].end_ms),
            (5000, 7250),
            "dur adds to begin"
        );
        assert_eq!(
            (lines[2].start_ms, lines[2].end_ms),
            (10_000, 12_500),
            "seconds metric"
        );
    }

    #[test]
    fn ttml_decodes_xml_entities() {
        let ttml = r#"<tt><body><div>
<p begin="1s" end="2s">Ana &amp; Juan &lt;3 &#191;s&#237;? &quot;claro&quot;</p>
</div></body></tt>"#;
        let lines = parse_subtitles(ttml).unwrap();
        assert_eq!(lines[0].text, "Ana & Juan <3 ¿sí? \"claro\"");
    }

    #[test]
    fn ttml_skips_untimed_and_empty_cues() {
        let ttml = r#"<tt><body><div>
<p region="r0">no timing at all</p>
<p begin="1s" end="1s">zero length</p>
<p begin="2s" end="3s"><span/></p>
<p begin="4s" end="5s">real</p>
</div></body></tt>"#;
        let lines = parse_subtitles(ttml).unwrap();
        assert_eq!(lines.len(), 1, "got: {lines:?}");
        assert_eq!(lines[0].text, "real");
        assert_eq!(lines[0].index, 0, "indexes are reassigned after filtering");
    }

    #[test]
    fn xml_that_is_not_ttml_is_a_loud_error() {
        // A stray XML file should say what it is, not silently yield nothing.
        let err =
            parse_subtitles("<?xml version=\"1.0\"?>\n<rss><channel/></rss>")
                .unwrap_err();
        assert!(matches!(err, SubtitleError::Parse(_)), "got: {err:?}");
    }

    // ── Speaking time ────────────────────────────────────────────────────

    fn cue(index: usize, start_ms: i64, end_ms: i64) -> SubtitleLine {
        SubtitleLine {
            index,
            start_ms,
            end_ms,
            text: format!("cue {index}"),
        }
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
