use super::*;

/// Episode metadata stamped into the sidecar. All optional — the daemon
/// fills in what it knows at ingest time.
#[derive(Debug, Clone, Default)]
pub struct SidecarMeta {
    pub title: Option<String>,
    pub source: Option<String>,
    pub lang: Option<String>,
    /// How much to trust this episode's transcript text — see
    /// [`crate::youtube::CaptionTrust`]. Held as a string because the sidecar
    /// is a wire format (like `lang`) and the tiers will grow to cover
    /// non-YouTube provenance such as Whisper output.
    pub caption_trust: Option<String>,
}

/// The offset-remap sidecar shipped next to the condensed `.m4a`. It is the
/// bridge between the condensed timeline (what the player hears) and the
/// source timeline (where each line lives in the original episode).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sidecar {
    pub title: Option<String>,
    pub source: Option<String>,
    pub lang: Option<String>,
    /// The show's verbatim display name + STABLE platform id, stamped by
    /// `rebuild_deliverable` from the episode store. They travel WITH the
    /// deliverable (upload → restore), so an episode whose take store is gone
    /// still groups with its show instead of splitting off on a name change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_id: Option<String>,
    /// Transcript provenance (`"human"`, `"auto"`, …). `default` + skip keeps
    /// every sidecar written before this field existed readable, and keeps it
    /// out of the JSON for episodes whose provenance we don't know.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption_trust: Option<String>,
    pub spans: Vec<SidecarSpan>,
    pub lines: Vec<SidecarLine>,
}

/// One kept span: where it came from and where it landed.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarSpan {
    pub source_start_ms: i64,
    pub source_end_ms: i64,
    pub condensed_start_ms: i64,
}

/// One kept subtitle line remapped into the condensed timeline.
/// `start_ms`/`end_ms` are the line's padded window in CONDENSED time (what
/// the player highlights against); `source_start_ms` is the line's original
/// unpadded start in SOURCE time (provenance — e.g. cutting a video clip
/// from the original episode later).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarLine {
    pub index: usize,
    pub text: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub source_start_ms: i64,
}

/// [`build_sidecar`], but a line whose padded window leans over a span edge
/// is CLAMPED into its best-overlapping span instead of failing the rebuild.
///
/// Needed by full-audio spans: `lines_in_ranges` deliberately keeps a line
/// sitting up to [`PAD_MS`] outside the audible coverage (most of its audio
/// exists), so its padded window can poke past the span boundary. Under
/// dialogue-driven spans that was impossible by construction, and the strict
/// error stays load-bearing there.
pub fn build_sidecar_clamped(
    lines: &[SubtitleLine],
    spans: &[Span],
    total_duration_ms: Option<i64>,
    meta: SidecarMeta,
) -> Result<Sidecar, CondenseError> {
    let mut condensed_starts = Vec::with_capacity(spans.len());
    let mut acc = 0i64;
    for span in spans {
        condensed_starts.push(acc);
        acc += span.duration_ms();
    }

    let mut sidecar_lines = Vec::with_capacity(lines.len());
    for line in lines {
        let Some((padded_start, padded_end)) =
            padded_window(line, total_duration_ms)
        else {
            continue;
        };
        // Best-overlapping span; a line with no overlap at all was simply not
        // captured and is dropped from the listing.
        let best = spans
            .iter()
            .enumerate()
            .map(|(i, s)| {
                (i, (padded_end.min(s.end_ms) - padded_start.max(s.start_ms)))
            })
            .filter(|&(_, overlap)| overlap > 0)
            .max_by_key(|&(_, overlap)| overlap);
        let Some((span_idx, _)) = best else { continue };
        let span = &spans[span_idx];
        let condensed_start = condensed_starts[span_idx];
        let start = padded_start.max(span.start_ms);
        let end = padded_end.min(span.end_ms);
        sidecar_lines.push(SidecarLine {
            index: line.index,
            text: line.text.clone(),
            start_ms: condensed_start + (start - span.start_ms),
            end_ms: condensed_start + (end - span.start_ms),
            source_start_ms: line.start_ms,
        });
    }

    let sidecar_spans = spans
        .iter()
        .zip(&condensed_starts)
        .map(|(span, &condensed_start_ms)| SidecarSpan {
            source_start_ms: span.start_ms,
            source_end_ms: span.end_ms,
            condensed_start_ms,
        })
        .collect();

    Ok(Sidecar {
        title: meta.title,
        source: meta.source,
        lang: meta.lang,
        caption_trust: meta.caption_trust,
        show: None,
        show_id: None,
        spans: sidecar_spans,
        lines: sidecar_lines,
    })
}

pub fn build_sidecar(
    lines: &[SubtitleLine],
    spans: &[Span],
    total_duration_ms: Option<i64>,
    meta: SidecarMeta,
) -> Result<Sidecar, CondenseError> {
    // Each span starts where the previous span's audio ended.
    let mut condensed_starts = Vec::with_capacity(spans.len());
    let mut acc = 0i64;
    for span in spans {
        condensed_starts.push(acc);
        acc += span.duration_ms();
    }

    let mut sidecar_lines = Vec::with_capacity(lines.len());
    for line in lines {
        let Some((padded_start, padded_end)) =
            padded_window(line, total_duration_ms)
        else {
            continue; // dropped by merge_spans too — no audio for it
        };
        let span_idx = spans
            .iter()
            .position(|s| padded_start >= s.start_ms && padded_end <= s.end_ms)
            .ok_or(CondenseError::LineOutsideSpans { index: line.index })?;
        let span = &spans[span_idx];
        let condensed_start = condensed_starts[span_idx];
        sidecar_lines.push(SidecarLine {
            index: line.index,
            text: line.text.clone(),
            start_ms: condensed_start + (padded_start - span.start_ms),
            end_ms: condensed_start + (padded_end - span.start_ms),
            source_start_ms: line.start_ms,
        });
    }

    let sidecar_spans = spans
        .iter()
        .zip(&condensed_starts)
        .map(|(span, &condensed_start_ms)| SidecarSpan {
            source_start_ms: span.start_ms,
            source_end_ms: span.end_ms,
            condensed_start_ms,
        })
        .collect();

    Ok(Sidecar {
        title: meta.title,
        source: meta.source,
        lang: meta.lang,
        // Stamped by `rebuild_deliverable` — condense only knows the files.
        show: None,
        show_id: None,
        caption_trust: meta.caption_trust,
        spans: sidecar_spans,
        lines: sidecar_lines,
    })
}

// ── ffmpeg execution ─────────────────────────────────────────────────────
