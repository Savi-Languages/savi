/// Depth weights for implicit (non-reviewer) reinforcement, as fractions of a
/// full "Good" review's stability effect.
///
/// [`DepthWeights::ANCHORED`] is the hand-set vector, reasoned from the
/// retrieval-practice literature. [`DepthWeights::default()`] is the **active**
/// vector, parsed from `data/depth_weights.json`, which SV-23's trainer
/// (`cargo run -p savi-cloud --bin train-weights`) rewrites when a fit clears
/// its evidence bar. Parameters the data cannot identify keep their ANCHORED
/// value — see `docs/learning/review-algorithm.md` → Fitting the depth weights.
/// Missing fields fall back to [`DepthWeights::ANCHORED`], NOT to
/// `Default` — `Default` parses this very file, so pointing serde at it would
/// re-enter the `LazyLock` mid-initialization. Anchored-as-default is also the
/// semantics we want: a file listing only the fitted parameters leaves every
/// other weight at its hand-set value.
#[derive(
    Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "camelCase", default = "DepthWeights::anchored")]
pub struct DepthWeights {
    /// Word READ on screen with no aid (`watch:` sources) — an unaided
    /// RETRIEVAL, scaled by how likely it is that one actually happened.
    ///
    /// This is a ceiling, not a flat rate: the credit applied is `w · r`,
    /// where `r` is the word's retrievability at that instant. Founder's
    /// observation, and it was right — a bare word demands more processing
    /// than a glossed one, since nobody handed you the meaning. Reading it and
    /// carrying on IS retrieval practice, and glossing only fires below the
    /// proficiency threshold, so a bare word is usually one the scheduler
    /// already believes you know. Weighting that below restudy had it exactly
    /// backwards.
    ///
    /// What the old flat `0.05` really encoded was CONFIDENCE that anything
    /// happened at all — you may equally have skimmed past the word. Scaling
    /// by `r` keeps that caution where it belongs (a word you don't know,
    /// shown bare, earns almost nothing) while paying out where the retrieval
    /// was probably real.
    ///
    /// It also stops the model contradicting itself: the anchor already moved
    /// by exactly this fraction (see `apply_implicit`), so stability now
    /// follows the same rule the clock always did.
    pub bare_read: f64,
    /// Word HEARD unaided in ambient system audio (`ambient:` sources).
    ///
    /// Split from [`Self::bare_read`] by SV-23: hearing a word in speech you
    /// cannot pause and reading it in a subtitle are different retrieval
    /// events, and for a listening-first product the difference is the
    /// product. Same `× r` shape and partial anchor move as reading.
    pub bare_heard: f64,
    /// Word heard again in the re-listen player (`episode:` sources) —
    /// deliberate repeat exposure to material the user already chose.
    pub bare_relisten: f64,
    /// The card's own word PLAYED as audio during a review.
    ///
    /// Records that the word was *heard*, where the review contexts record
    /// that it was *shown*. Borrowed the bare weight until SV-23 gave it its
    /// own; same `× r` shape (we are still inferring whether a retrieval
    /// happened) with the partial anchor move.
    pub review_audio: f64,
    /// Inline gloss label displayed unprompted — passive restudy.
    pub glossed: f64,
    /// User revealed the gloss on demand — attention + failed/unsure recall.
    pub hover_glossed: f64,
    /// A word merely CO-OCCURRING in an example line the user played.
    ///
    /// The shallowest signal there is: attention was on the card's word, and
    /// this one arrived alongside it, heard once, unglossed, possibly
    /// unnoticed. Scaled by retrievability like the bare weights — for the same
    /// reason, doubled. We are guessing both whether a retrieval happened AND
    /// whether the word was attended to at all.
    pub line_incidental: f64,
    /// A comprehension review acting as implicit reinforcement of the
    /// production direction of the same pair.
    pub cross_from_comprehension: f64,
    /// A production review acting as implicit reinforcement of the
    /// comprehension direction of the same pair (deepest cross signal).
    pub cross_from_production: f64,
    /// Fraction of the "Again" difficulty step applied on a hover-gloss that
    /// did NOT clear [`HOVER_LAPSE_MIN_DWELL_MS`] — weak evidence of failed
    /// retrieval. A qualifying hover uses [`Self::hover_lapse`] instead, which
    /// scales the same step.
    pub hover_difficulty_step: f64,
    /// How much of an "Again" a hover held past [`HOVER_LAPSE_MIN_DWELL_MS`]
    /// is worth — the single knob for the partial-lapse update (2026-08-18).
    ///
    /// Nobody hovers a word they can read, so a deliberate reveal is the
    /// clearest evidence the log carries that recall failed. Until this
    /// existed the fold read it as *reinforcement*: on a card at `S = 10 d`,
    /// `D = 5`, `R = 0.9`, looking a word up moved its next review from 10
    /// days out to 15 — admitting you did not know a word made savi ask you
    /// about it less often.
    ///
    /// It is deliberately ONE number scaling BOTH axes, because λ *is* "how
    /// much of an Again this is":
    ///
    /// ```text
    /// S' = S + λ · (lapse_stability(S, D, R) − S)
    /// D' = D + λ · 2·w6
    /// ```
    ///
    /// Not 1.0, because a hover is not quite a failed graded review — some
    /// are confirmation ("I think it's X") rather than blank incomprehension,
    /// and unlike a rating there was no prompt. 0.6 is hand-set like every
    /// other anchored weight; the data can move it.
    pub hover_lapse: f64,
    /// A scene line SHOWN as text (SV-10, `chat:read:` sources).
    ///
    /// Above [`Self::bare_read`] because the situations differ in the one way
    /// that matters: a subtitle can be skimmed while the video runs on, but a
    /// line in a scene is one the learner has to answer. The response
    /// obligation is the evidence that they read it.
    pub chat_read: f64,
    /// The same scene line HEARD, spoken by the app (`chat:heard:`).
    ///
    /// A separate event from the shown one, deliberately: the founder's rule
    /// is that a sentence both displayed and voiced is two encounters, because
    /// reading it and hearing it are different retrievals. Same weight as
    /// reading it for now — unaided under the same obligation — and the
    /// trainer can separate them once there is data.
    pub chat_heard: f64,
    /// The learner PRODUCED the word in a scene, unaided (`chat:spoken:`).
    ///
    /// The deepest signal the passive log carries. Recall + articulation with
    /// nothing on screen to copy from is close to a production review, and the
    /// anchored value sits well above every receptive weight but below a
    /// graded 1.0: the learner was not asked, and nobody marked it right.
    pub chat_spoken: f64,
    /// The learner produced it, but it was ON SCREEN (`chat:echo:`).
    ///
    /// The echo hazard, priced. A scene feeds the learner its target words, so
    /// repeating one that is visible is copying rather than retrieval. Still a
    /// real encounter — the founder's rule is that production counts whether
    /// or not it was correct — but weighted like being handed the meaning,
    /// which is what happened.
    pub chat_echo: f64,
    /// Stability (DAYS) a card is seeded with the first time it is met
    /// passively — before any grade has ever been observed.
    ///
    /// Not a fraction like the others, and added late (SV-23) because the data
    /// insisted. It was previously hard-coded to `initial_stability(1)`
    /// (0.4872 days), the FSRS initial stability for a card you just answered
    /// "Again" on — i.e. the model asserted that merely *hearing* a word once
    /// leaves it as strong as failing a review of it does.
    ///
    /// It turns out to be the parameter that actually matters. Passive
    /// encounters cluster in time (a word recurs five times in one episode),
    /// and each one moves the anchor nearly to now, so the next sees r ≈ 1 and
    /// `stability_increase` → 1 — FSRS's spacing effect working exactly as
    /// designed. The consequence is that for most passively-met cards the
    /// stability never leaves this seed, which makes the seed, not the depth
    /// weights, the dominant term in every prediction about them.
    pub passive_seed_stability: f64,
}

impl DepthWeights {
    /// The hand-set vector, reasoned from the retrieval-practice literature.
    ///
    /// Moves only by human decision. It is the reference every scheduler test
    /// asserts against, the fallback for parameters SV-23's fit cannot
    /// identify, and the starting point of the fit itself.
    pub const ANCHORED: Self = Self {
        // Ceiling for a certain retrieval — the value at r = 1. Above
        // `glossed`, because succeeding unaided beats being told. All four
        // unaided contexts start from the one number the literature argument
        // produced; the data decides whether they diverge.
        bare_read: 0.20,
        bare_heard: 0.20,
        bare_relisten: 0.20,
        review_audio: 0.20,
        glossed: 0.10,
        hover_glossed: 0.20,
        // Below every attended context. A review session can play a lot of
        // lines, and each carries ~8 words the learner never looked at; this
        // must not let flashcard sessions quietly manufacture vocabulary
        // knowledge.
        line_incidental: 0.04,
        cross_from_comprehension: 0.5,
        cross_from_production: 1.0,
        hover_difficulty_step: 0.25,
        hover_lapse: 0.6,
        // A scene line carries a response obligation a subtitle does not, so
        // both receptive chat weights sit just above `bare_read`'s 0.20.
        chat_read: 0.25,
        chat_heard: 0.25,
        // Unaided production: the deepest passive signal, below a graded
        // review because nobody asked and nobody marked it.
        chat_spoken: 0.40,
        // Copying a visible word. Level with `glossed` — the meaning was, in
        // effect, handed over.
        chat_echo: 0.10,
        // = initial_stability(1). The value it was hard-coded to before SV-23
        // made it visible, kept here so ANCHORED reproduces the old behaviour
        // exactly and adopting a fit is a deliberate, reviewable change.
        passive_seed_stability: 0.4872,
    };

    /// [`Self::ANCHORED`] as a function, for `#[serde(default = ...)]`.
    pub fn anchored() -> Self {
        Self::ANCHORED
    }

    /// Field-order-stable view for the trainer: (name, value) for all ten.
    ///
    /// The optimizer works on a plain `[f64; N]`, so it needs one canonical
    /// ordering. Defining it here — beside the struct — is what keeps the
    /// trainer from silently transposing two weights after a field is added.
    pub const NAMES: [&'static str; DEPTH_WEIGHT_COUNT] = [
        "bareRead",
        "bareHeard",
        "bareRelisten",
        "reviewAudio",
        "glossed",
        "hoverGlossed",
        "lineIncidental",
        "crossFromComprehension",
        "crossFromProduction",
        "hoverDifficultyStep",
        "hoverLapse",
        "chatRead",
        "chatHeard",
        "chatSpoken",
        "chatEcho",
        "passiveSeedStability",
    ];

    /// Inclusive fit bounds per parameter, in [`Self::NAMES`] order.
    ///
    /// The cross weights get headroom above 1.0 so `cross_from_production`
    /// (anchored at exactly 1.0) is not pinned against its own boundary — a
    /// parameter sitting on a bound breaks the likelihood-ratio test's
    /// assumption of an interior optimum.
    pub const BOUNDS: [(f64, f64); DEPTH_WEIGHT_COUNT] = [
        (0.0, 1.0),
        (0.0, 1.0),
        (0.0, 1.0),
        (0.0, 1.0),
        (0.0, 1.0),
        (0.0, 1.0),
        (0.0, 1.0),
        (0.0, 1.5),
        (0.0, 1.5),
        (0.0, 1.0),
        // hoverLapse. Capped at 1.0: a hover may be worth AT MOST a full
        // Again, never more — beyond that the fold would claim a reveal is
        // worse evidence than a failed graded review, which it is not.
        (0.0, 1.0),
        // The four chat weights. Bounded like the other implicit weights: a
        // scene encounter may be worth at most a full review, never more.
        (0.0, 1.0),
        (0.0, 1.0),
        (0.0, 1.0),
        (0.0, 1.0),
        // Days, not a fraction. Floor above zero because a stability of 0 is
        // undefined in the forgetting curve; ceiling at three weeks, which is
        // FSRS's own maturity line — a passively-met word claiming more than
        // that would be an extraordinary claim.
        (0.01, 21.0),
    ];

    pub fn to_array(self) -> [f64; DEPTH_WEIGHT_COUNT] {
        [
            self.bare_read,
            self.bare_heard,
            self.bare_relisten,
            self.review_audio,
            self.glossed,
            self.hover_glossed,
            self.line_incidental,
            self.cross_from_comprehension,
            self.cross_from_production,
            self.hover_difficulty_step,
            self.hover_lapse,
            self.chat_read,
            self.chat_heard,
            self.chat_spoken,
            self.chat_echo,
            self.passive_seed_stability,
        ]
    }

    pub fn from_array(a: [f64; DEPTH_WEIGHT_COUNT]) -> Self {
        Self {
            bare_read: a[0],
            bare_heard: a[1],
            bare_relisten: a[2],
            review_audio: a[3],
            glossed: a[4],
            hover_glossed: a[5],
            line_incidental: a[6],
            cross_from_comprehension: a[7],
            cross_from_production: a[8],
            hover_difficulty_step: a[9],
            hover_lapse: a[10],
            chat_read: a[11],
            chat_heard: a[12],
            chat_spoken: a[13],
            chat_echo: a[14],
            passive_seed_stability: a[15],
        }
    }

    /// Which unaided weight a `Bare` encounter earns, by source provenance.
    ///
    /// Level-2 routing on the source prefix rather than new Level-1 contexts:
    /// every historical bare row is already written as `bare` and events are
    /// immutable, so new contexts would reclassify nothing while this
    /// reclassifies the whole log for free. Same division of responsibility as
    /// [`plausible_instant`] — repair the projection, never the log.
    ///
    /// Unknown or missing provenance falls back to `bare_read`, the
    /// on-screen reading case that produced the original hand-set number.
    /// Which unaided weight a `Bare` encounter earns, by source provenance.
    ///
    /// SV-10 goes one segment deeper for `chat:`, because one prefix has to
    /// carry four different acts — a line read, the same line heard, a word
    /// produced unaided, and a word copied off the screen. Routing on the
    /// source keeps the alternative (four new Level-1 `EncounterContext`
    /// variants) off the table: contexts are written into immutable rows and
    /// would reclassify nothing retroactively, while this reclassifies the
    /// whole log for free and lets the echo split be re-tuned later without
    /// touching a single stored event.
    pub fn bare_for_source(&self, source: Option<&str>) -> f64 {
        let mut parts = source.unwrap_or("").split(':');
        match (parts.next(), parts.next()) {
            (Some("ambient"), _) => self.bare_heard,
            (Some("episode"), _) => self.bare_relisten,
            (Some("chat"), Some("read")) => self.chat_read,
            (Some("chat"), Some("heard")) => self.chat_heard,
            (Some("chat"), Some("spoken")) => self.chat_spoken,
            (Some("chat"), Some("echo")) => self.chat_echo,
            // An unrecognised chat modality is still a chat encounter, and
            // reading is the one that cannot be wrong on a text-first surface.
            (Some("chat"), _) => self.chat_read,
            _ => self.bare_read,
        }
    }
}

/// Number of free parameters in [`DepthWeights`] — the trainer's dimension.
pub const DEPTH_WEIGHT_COUNT: usize = 16;

/// The active weight vector, as shipped in `data/depth_weights.json`.
///
/// Parsed once. A malformed or absent file falls back to
/// [`DepthWeights::ANCHORED`] rather than panicking: the scheduler running on
/// literature-anchored numbers is a far better failure than the cloud refusing
/// to start.
static ACTIVE_WEIGHTS: std::sync::LazyLock<DepthWeights> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str::<ActiveWeightsFile>(include_str!(
            "../../data/depth_weights.json"
        ))
        .map(|f| f.weights)
        .unwrap_or(DepthWeights::ANCHORED)
    });

/// Shape of `data/depth_weights.json`. Only `weights` is read at runtime; the
/// `provenance` block exists so a fitted vector is never a set of anonymous
/// magic numbers, and is deserialized as opaque JSON.
#[derive(serde::Deserialize)]
struct ActiveWeightsFile {
    weights: DepthWeights,
}

impl Default for DepthWeights {
    pub(super) fn default() -> Self {
        *ACTIVE_WEIGHTS
    }
}
