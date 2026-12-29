use super::*;

/// How many times each word's line plays in the reel.
pub const DEFAULT_REPEAT: u32 = 2;

/// Silence between repeats of the same line — a breath, not a pause.
pub const REPEAT_GAP_MS: i64 = 400;

/// Silence between word blocks — long enough to reset attention.
pub const WORD_GAP_MS: i64 = 900;

/// One word the caller chose for the reel, pinned to its best subtitle line
/// (`line_index` is the sidecar line's `index` field — the subtitle index,
/// not a positional offset).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapWord {
    pub lemma: String,
    pub line_index: usize,
}

/// One planned slice of the reel. `Clip` times are CONDENSED-timeline
/// milliseconds, straight from the sidecar's line windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReelSegment {
    Clip { start_ms: i64, end_ms: i64 },
    Silence { duration_ms: i64 },
}

impl ReelSegment {
    pub fn duration_ms(&self) -> i64 {
        match self {
            ReelSegment::Clip { start_ms, end_ms } => end_ms - start_ms,
            ReelSegment::Silence { duration_ms } => *duration_ms,
        }
    }
}

/// What [`plan_reel`] produced: the segment sequence plus an account of
/// which words made it in (reel order) and which were skipped because their
/// line isn't in the sidecar (or has an empty window).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ReelPlan {
    pub segments: Vec<ReelSegment>,
    /// Words included, in reel order.
    pub words: Vec<RecapWord>,
    /// Words skipped: `line_index` not found in the sidecar, or the line's
    /// window is empty (`end_ms <= start_ms`). Reported, never silently lost.
    pub missing: Vec<RecapWord>,
}

impl ReelPlan {
    /// Exact duration the assembled reel should have.
    pub fn total_duration_ms(&self) -> i64 {
        self.segments.iter().map(ReelSegment::duration_ms).sum()
    }
}

/// PURE planner: for each word (in caller order), the word's line repeated
/// `repeat` times with `gap_ms` silence between repeats, and `word_gap_ms`
/// silence between word blocks — never after the last one.
///
/// - `repeat == 0` is clamped to 1 (a word with zero plays is not a word in
///   the reel; the caller picked it deliberately).
/// - Non-positive gaps emit no silence segment at all.
/// - Words whose line can't be resolved are skipped and reported via
///   [`ReelPlan::missing`].
pub fn plan_reel(
    sidecar: &Sidecar,
    words: &[RecapWord],
    repeat: u32,
    gap_ms: i64,
    word_gap_ms: i64,
) -> ReelPlan {
    let repeat = repeat.max(1);
    let mut plan = ReelPlan::default();

    for word in words {
        let line = sidecar.lines.iter().find(|l| l.index == word.line_index);
        let Some(line) = line.filter(|l| l.end_ms > l.start_ms) else {
            plan.missing.push(word.clone());
            continue;
        };

        // Word gap goes BEFORE every block but the first — equivalent to
        // "after each block except the last", and immune to later skips.
        if !plan.words.is_empty() && word_gap_ms > 0 {
            plan.segments.push(ReelSegment::Silence {
                duration_ms: word_gap_ms,
            });
        }
        for i in 0..repeat {
            if i > 0 && gap_ms > 0 {
                plan.segments.push(ReelSegment::Silence {
                    duration_ms: gap_ms,
                });
            }
            plan.segments.push(ReelSegment::Clip {
                start_ms: line.start_ms,
                end_ms: line.end_ms,
            });
        }
        // ── GLOSS INSERTION POINT ────────────────────────────────────────
        // When TTS lands, the word's one-line gloss segment is emitted HERE:
        // after the repeats, before the next word's gap. Per-word structure
        // becomes: line ×repeat (gap_ms between) → gap_ms → gloss.
        plan.words.push(word.clone());
    }
    plan
}

// ── Errors ───────────────────────────────────────────────────────────────
