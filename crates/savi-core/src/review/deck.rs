use super::{is_mature, Direction, EncounterRef, LemmaCards, DAY_MS};
use std::collections::HashMap;

/// The replayed deck for one (lang, direction-agnostic) event history.
#[derive(Debug, Clone, Default)]
pub struct Deck {
    /// (lemma, direction) → cards.
    pub cards: HashMap<(String, Direction), LemmaCards>,
    /// (lemma, scene id) pairs a scene tap has already lapsed.
    ///
    /// A tap in a scene is a full-strength lapse ([`is_deliberate_reveal`]),
    /// and a scene repeats its register words across lines BY DESIGN — so
    /// uncapped, five taps on one word over two minutes took it from S=20d to
    /// S≈1d with difficulty pinned at 10. Tapping it again in the same scene is
    /// the same failure, already counted. On the deck rather than local to the
    /// fold so `fold(a ++ b)` and `fold(a).fold_more(b)` still agree.
    pub scene_lapses: std::collections::HashSet<(String, String)>,
    /// lemma → (uppercase-initial encounter surfaces, total surfaces) — the
    /// ES proper-noun heuristic input (JA is filtered by the analyzer).
    pub surface_case: HashMap<String, (u64, u64)>,
    /// lemma → the distinct FORMS the learner met it as, most recent first.
    ///
    /// Cards are keyed by lemma, which is the right unit to SCHEDULE and the
    /// wrong one to show: `mío` is correct and `mía` is what was heard. This
    /// carries the encounters back out of the fold so a card can be prompted
    /// with a form — and, when the source addresses a subtitle line, with the
    /// sentence it was heard in.
    ///
    /// Several rather than one, so successive reviews of the same card can
    /// show DIFFERENT forms (`mía`, then `míos`, then `mías`). A card that
    /// always prompts with the same surface teaches that surface; rotating
    /// them is what teaches that they are one word — which is the entire
    /// claim lemma-keyed scheduling makes.
    ///
    /// Several LINES per form too ([`MAX_LINES_PER_FORM`]), because most words
    /// are only ever met in one form and one slot would freeze those cards on
    /// a single sentence. Stored grouped by surface — the just-met form's
    /// group first, newest line first inside it — and bounded to
    /// [`MAX_FORM_REFS`] spent breadth-first, so a rarely-met form keeps a
    /// line rather than being evicted for a common form's third one. Read it
    /// through [`rotation_order`], which interleaves the groups.
    pub encountered_as: HashMap<String, Vec<EncounterRef>>,
    /// All review events' occurred_at days (for throughput estimation).
    /// `(UTC day, lemma)` for every graded review, deduplicated.
    ///
    /// A SET, not a count of events: Anki-style relearning re-shows a lapsed
    /// word later in the same session, so one word can be graded two or three
    /// times in a sitting. Counting those as separate reviews would inflate
    /// the measured pace, shorten `t_alt`, and quietly reshuffle urgency —
    /// rewarding the user with a "faster" pace for failing more. Throughput
    /// means *distinct words cleared per day*, which is what the estimate is
    /// actually about.
    /// `pub` so the projection can be persisted and restored verbatim
    /// (savi-cloud `lemma_state`); still written only by the fold.
    pub review_day_words: std::collections::HashSet<(i64, String)>,
    /// lemma → the instant it BECAME comprehension-mature, for lemmas that are
    /// mature now. See [`Deck::maturity_changed_at`].
    pub mature_since: HashMap<String, i64>,
    /// lemma → the instant it STOPPED being comprehension-mature, for lemmas
    /// that were and no longer are (a lapse dropped a sense below the line).
    ///
    /// Disjoint from `mature_since` by construction: a lemma is in at most one
    /// of them, and in neither until it first matures.
    pub de_matured_at: HashMap<String, i64>,
}

impl Deck {
    /// Record a crossing of the maturity line for one lemma, if this event
    /// caused one. Called after every folded event, from inside the replay —
    /// which is the only place the instant of a crossing is knowable.
    ///
    /// Why the fold and not a read: maturity is a step function whose edges
    /// are events, so "when did this word become known?" is answerable exactly
    /// here and NOWHERE else without replaying the log again. Replaying it
    /// again — four times, once per gain window — is precisely what this
    /// retires (SV-26).
    pub(super) fn note_maturity(&mut self, lemma: &str, at: i64) {
        let mature = self
            .cards
            .get(&(lemma.to_string(), Direction::Comprehension))
            .is_some_and(is_mature);
        let was = self.mature_since.contains_key(lemma);
        if mature == was {
            return;
        }
        if mature {
            self.mature_since.insert(lemma.to_string(), at);
            self.de_matured_at.remove(lemma);
        } else {
            self.mature_since.remove(lemma);
            self.de_matured_at.insert(lemma.to_string(), at);
        }
    }

    /// When this lemma last crossed the comprehension-maturity line, and which
    /// way: `Some((true, at))` if it BECAME mature then and still is,
    /// `Some((false, at))` if it stopped being mature then, `None` if it has
    /// never been mature.
    pub fn maturity_changed_at(&self, lemma: &str) -> Option<(bool, i64)> {
        if let Some(at) = self.mature_since.get(lemma) {
            return Some((true, *at));
        }
        self.de_matured_at.get(lemma).map(|at| (false, *at))
    }

    /// Trailing-average reviews/day over the last `window_days` days with the
    /// cold-start default when no history exists.
    /// Measured throughput, or `None` when there is no review history in the
    /// window to measure.
    ///
    /// Separate from [`Self::throughput_per_day`] because the two callers want
    /// different things: the urgency maths needs *a* number and is happy with
    /// a default, but the UI must not present that default as the user's own
    /// pace — "~6 days to clear at your current pace" is a fabrication before
    /// anyone has reviewed anything.
    pub fn measured_throughput_per_day(
        &self,
        now_ms: i64,
        window_days: i64,
    ) -> Option<f64> {
        let today = now_ms.div_euclid(DAY_MS);
        let recent: Vec<i64> = self
            .review_day_words
            .iter()
            .map(|(day, _)| *day)
            .filter(|d| today - d < window_days && today - d >= 0)
            .collect();
        if recent.is_empty() {
            return None;
        }
        let earliest = recent.iter().min().copied().unwrap_or(today);
        let span = ((today - earliest) + 1).max(1) as f64;
        Some(recent.len() as f64 / span)
    }

    pub fn throughput_per_day(
        &self,
        now_ms: i64,
        window_days: i64,
        default: f64,
    ) -> f64 {
        // Averaged over the days SPANNED since the earliest recent review, not
        // just the active ones, so sparse reviewing reads as low throughput.
        self.measured_throughput_per_day(now_ms, window_days)
            .unwrap_or(default)
    }
}
