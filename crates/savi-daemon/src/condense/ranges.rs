use super::*;

/// Padding added before and after every subtitle line, so condensed audio
/// keeps a breath of context and cuts don't clip speech onsets.
pub const PAD_MS: i64 = 250;

/// Padded windows closer than this are merged into one span. Below ~1.2s the
/// cut is more jarring than the silence it saves (per shuku/subs2cia).
pub const JOIN_GAP_MS: i64 = 1200;

/// Pure function: subtitle lines → keep-spans on the source timeline.
///
/// Each line is padded by [`PAD_MS`] on both sides (clamped at 0 and, when
/// known, at `total_duration_ms`), then windows whose gap is `<`
/// [`JOIN_GAP_MS`] are merged. Lines whose padded window is empty after
/// clamping (entirely past the end of the audio) are dropped.
pub fn merge_spans(
    lines: &[SubtitleLine],
    total_duration_ms: Option<i64>,
) -> Vec<Span> {
    let mut windows: Vec<(i64, i64)> = lines
        .iter()
        .filter_map(|l| padded_window(l, total_duration_ms))
        .collect();
    windows.sort_unstable();

    let mut spans: Vec<Span> = Vec::new();
    for (start_ms, end_ms) in windows {
        match spans.last_mut() {
            Some(last) if start_ms - last.end_ms < JOIN_GAP_MS => {
                // Overlapping windows (simultaneous cues) have a negative
                // gap and fold in here too; max() keeps contained windows
                // from shrinking the span.
                last.end_ms = last.end_ms.max(end_ms);
            }
            _ => spans.push(Span { start_ms, end_ms }),
        }
    }
    spans
}

/// A line's padded, clamped keep-window on the source timeline. `None` when
/// the window is empty after clamping (the line's audio lies entirely past
/// the end of the source file). Shared by [`merge_spans`] and
/// [`build_sidecar`] so the two can never disagree about a line's window.
pub(super) fn padded_window(
    line: &SubtitleLine,
    total_duration_ms: Option<i64>,
) -> Option<(i64, i64)> {
    let start = (line.start_ms - PAD_MS).max(0);
    let mut end = line.end_ms + PAD_MS;
    if let Some(total) = total_duration_ms {
        end = end.min(total);
    }
    (end > start).then_some((start, end))
}

// ── Covered-range filtering (partial captures) ───────────────────────────

/// `ranges` minus `holes` — both half-open, both assumed sorted-mergeable.
pub fn subtract_ranges(
    ranges: &[(i64, i64)],
    holes: &[(i64, i64)],
) -> Vec<(i64, i64)> {
    let mut out = Vec::new();
    for &(start, end) in ranges {
        let mut cursor = start;
        for &(hole_start, hole_end) in holes {
            if hole_end <= cursor || hole_start >= end {
                continue;
            }
            if hole_start > cursor {
                out.push((cursor, hole_start.min(end)));
            }
            cursor = cursor.max(hole_end);
            if cursor >= end {
                break;
            }
        }
        if cursor < end {
            out.push((cursor, end));
        }
    }
    out.into_iter().filter(|(a, b)| b > a).collect()
}

/// Keep only the subtitle lines whose dialogue actually has captured audio.
///
/// A partial capture (the user watched part of an episode) covers only some
/// media-time `ranges`; subtitle lines outside those ranges have no audio and
/// would otherwise become silent gaps in the condensed output. A line is kept
/// when its `[start_ms, end_ms]` window, expanded by `pad_ms` on each side,
/// overlaps ANY range — i.e.
/// `line.start_ms - pad_ms < range_end && line.end_ms + pad_ms > range_start`.
/// The `pad_ms` slack mirrors [`PAD_MS`] so a line whose padded audio window
/// just reaches into a covered range is kept (it lines up with the span the
/// audio actually carries). Pure — no ffmpeg, returns lines in input order.
pub fn lines_in_ranges(
    lines: &[SubtitleLine],
    ranges: &[(i64, i64)],
    pad_ms: i64,
) -> Vec<SubtitleLine> {
    lines
        .iter()
        .filter(|line| {
            ranges.iter().any(|&(range_start, range_end)| {
                line.start_ms - pad_ms < range_end
                    && line.end_ms + pad_ms > range_start
            })
        })
        .cloned()
        .collect()
}

// ── Sidecar (offset remap) ───────────────────────────────────────────────

/// Remap every kept line into the condensed timeline.
///
/// A span's condensed start is the sum of the durations of the spans before
/// it; a line's condensed start is
/// `span_condensed_start + (line_start_padded_clamped - span_source_start)`
/// (its condensed end mirrors this with the padded end). Pass the same
/// `lines`, `spans`, and `total_duration_ms` that produced the spans via
/// [`merge_spans`] — a line that lands outside every span is a contract
/// violation and returns [`CondenseError::LineOutsideSpans`].
/// Spans for the FULL-audio deliverable: the audible captured coverage
/// verbatim, clamped into the real audio — NOT line windows.
///
/// Condensing to dialogue-only is a play-time choice now (the player skips
/// inter-line gaps when the user asks): cutting the connective audio at
/// capture time destroyed scene/music context that anchors episodic recall,
/// and — because takes are dropped after the Drive offload — did so
/// irreversibly. `None` coverage (the manual-ingest path) means the whole
/// file is the capture.
pub fn full_spans(
    audible: Option<&[(i64, i64)]>,
    total_duration_ms: Option<i64>,
) -> Vec<Span> {
    match audible {
        Some(ranges) => {
            let mut spans: Vec<Span> = ranges
                .iter()
                .map(|&(start, end)| Span {
                    start_ms: start.max(0),
                    end_ms: match total_duration_ms {
                        Some(total) => end.min(total),
                        None => end,
                    },
                })
                .filter(|s| s.end_ms > s.start_ms)
                .collect();
            spans.sort_by_key(|s| s.start_ms);
            // Merge touching/overlapping neighbours so the cut list is minimal.
            let mut merged: Vec<Span> = Vec::with_capacity(spans.len());
            for span in spans {
                match merged.last_mut() {
                    Some(last) if span.start_ms <= last.end_ms => {
                        last.end_ms = last.end_ms.max(span.end_ms);
                    }
                    _ => merged.push(span),
                }
            }
            merged
        }
        None => match total_duration_ms {
            Some(total) if total > 0 => vec![Span {
                start_ms: 0,
                end_ms: total,
            }],
            _ => Vec::new(),
        },
    }
}
