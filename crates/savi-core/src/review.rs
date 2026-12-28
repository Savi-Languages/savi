//! SV-20: the modified-FSRS review scheduler (see
//! docs/learning/review-algorithm.md).
//!
//! A pure, recomputable Level-2 projection: replaying (encounters + review
//! events) yields per-card memory state — **nothing scheduled is ever stored**
//! (hard constraint #3). Cards are (lemma, sense_key, direction) pairs; passive
//! encounters apply *confidence-weighted fractional* FSRS updates (bare
//! exposure scaled by retrievability — see docs/learning/review-algorithm.md),
//! explicit reviewer ratings apply the full FSRS-4.5 update.
//!
//! Everything here is deterministic: callers pass `now_ms` and an RNG seed.

use std::collections::HashMap;

use crate::encounter::{EncounterContext, TokenEncounter};
use crate::event::now_ms;
use crate::wordvalue::{EncounterModel, WordValue};

/// One epoch day in milliseconds.
pub(crate) const DAY_MS: i64 = 86_400_000;

/// How long before a rating a `ReviewAudio` encounter counts as that rating's
/// PROMPT rather than as listening exposure (SV-23).
///
/// Measured on the real log: from a card's audio playback to its rating is 1.9
/// s at p10, 4.0 s at p50, 9.4 s at p90, and 160 of 161 land inside a minute.
/// Two minutes is comfortably past the tail while staying far below any gap a
/// deliberate re-listen would sit in.
pub const PROMPT_AUDIO_WINDOW_MS: i64 = 120_000;

/// How long a revealed hover label must stay on screen before the fold reads
/// it as a failed retrieval rather than a twitch of the mouse (2026-08-18).
///
/// The clock the client reports starts when the real label replaces the
/// placeholder, so translation latency is already excluded — this is a
/// threshold on READING time, not on round-trip time.
///
/// It lives here, at Level 2, rather than in the extension: the client records
/// the measured dwell and the projection judges it, so retuning this number is
/// a cloud deploy instead of a browser-extension release. Same division of
/// responsibility as [`plausible_instant`].
pub const HOVER_LAPSE_MIN_DWELL_MS: i64 = 1_000;

/// Earliest instant an event may claim and still be believed: 2020-01-01.
///
/// Not paranoia — a real bug produced 81 of these. The re-listen player sent a
/// line's MEDIA time (`1711` ms = 1.7 s into the episode) where wall-clock was
/// expected, so encounters landed in 1970. FSRS then saw ~20,000 days between
/// that encounter and the next real one, drove retrievability to zero, and
/// applied an enormous stability increase — permanently marking words the user
/// had met a handful of times as Known.
///
/// The write side is fixed, but events are append-only: the bad rows cannot be
/// edited or deleted. Filtering them HERE, in the Level-2 projection, repairs
/// the derived state without touching the log — which is exactly the division
/// of responsibility that makes recomputed-not-stored worth having.
pub const EARLIEST_PLAUSIBLE_MS: i64 = 1_577_836_800_000;

/// Is this instant believable as something that happened to a user?
///
/// Rejects the epoch-adjacent values a media-time-as-timestamp bug produces.
/// Deliberately not an upper bound: a device with a fast clock produces
/// slightly-future events, and `sanitize` already handles those.
pub fn plausible_instant(at_ms: i64) -> bool {
    at_ms >= EARLIEST_PLAUSIBLE_MS
}

/// FSRS-4.5 pre-trained default weights (open-spaced-repetition defaults,
/// fitted on large public Anki review datasets). w0..w3 are the initial
/// stabilities per first grade; the rest parameterize the D/S update loop.
/// Per-user optimization is future work — see
/// docs/learning/review-algorithm.md.
pub const FSRS_WEIGHTS: [f64; 17] = [
    0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474,
    0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755,
];

/// Forgetting-curve shape (FSRS-4.5): R(t) = (1 + FACTOR·t/S)^DECAY, chosen
/// so R(S) = 0.9 — stability is "days until retrievability decays to 90%".
const DECAY: f64 = -0.5;
const FACTOR: f64 = 19.0 / 81.0;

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
            "../data/depth_weights.json"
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
    fn default() -> Self {
        *ACTIVE_WEIGHTS
    }
}

/// Card direction. Comprehension = target→known (recognition); production =
/// known→target (recall). Scheduled independently per pair.
// `Ord` so card keys can be sorted into a deterministic order — SV-23's
// cross-validation assigns folds from a sorted card list, since HashSet
// iteration order is not reproducible across runs.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    PartialOrd,
    Ord,
    serde::Serialize,
    serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Comprehension,
    Production,
}

impl Direction {
    pub fn as_str(&self) -> &'static str {
        match self {
            Direction::Comprehension => "comprehension",
            Direction::Production => "production",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "comprehension" => Direction::Comprehension,
            "production" => Direction::Production,
            _ => return None,
        })
    }

    pub fn review_context(&self) -> EncounterContext {
        match self {
            Direction::Comprehension => EncounterContext::ReviewComprehension,
            Direction::Production => EncounterContext::ReviewProduction,
        }
    }

    fn sibling(&self) -> Direction {
        match self {
            Direction::Comprehension => Direction::Production,
            Direction::Production => Direction::Comprehension,
        }
    }
}

/// How the reviewer chose to show this card (SV-23).
///
/// Recorded rather than recomputed. It is a fact about what happened, and the
/// append-only log is where facts about what happened live — a hash-based
/// reconstruction would re-label history whenever [`EXPLORATION_SHARE`] or the
/// hash changed, and would misattribute any rating whose session straddled UTC
/// midnight.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    serde::Serialize,
    serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum Selection {
    /// Ranked to the top by the urgency model — i.e. chosen BY the beliefs
    /// under test. The overwhelming majority of ratings, and unusable on its
    /// own for checking whether those beliefs are right.
    Urgency,
    /// Drawn uniformly from the whole reviewable vocabulary, independent of
    /// what the model believes. The unbiased subsample.
    Exploration,
}

impl Selection {
    pub fn as_str(&self) -> &'static str {
        match self {
            Selection::Urgency => "urgency",
            Selection::Exploration => "exploration",
        }
    }

    /// `None` for anything unrecognized, including the `NULL` on every rating
    /// that predates the column. Deliberately not defaulted to `Urgency`:
    /// "chosen by urgency" and "we do not know" are different claims, and
    /// collapsing them would quietly enlarge the biased sample.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "urgency" => Some(Selection::Urgency),
            "exploration" => Some(Selection::Exploration),
            _ => None,
        }
    }
}

/// An explicit reviewer rating — the third append-only event stream (beside
/// `TokenEncounter` and `LearningAction`). Client-UUID idempotent, immutable.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewEvent {
    pub id: String,
    pub lang: String,
    /// Dictionary form reviewed (analyzer lemma).
    pub lemma: String,
    /// Normalized sense key ([`normalize_sense_key`]) of the shown label.
    pub sense_key: String,
    /// The known-language label exactly as shown on the card.
    pub gloss: String,
    pub direction: Direction,
    /// FSRS grade: 1=Again, 2=Hard, 3=Good, 4=Easy.
    pub rating: u8,
    /// How the reviewer surfaced this card (SV-23). `None` on ratings that
    /// predate the column, and on any client that does not send it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<Selection>,
    pub occurred_at_ms: i64,
    pub created_at_ms: i64,
}

impl ReviewEvent {
    pub fn new(
        lang: &str,
        lemma: &str,
        gloss: &str,
        direction: Direction,
        rating: u8,
    ) -> Self {
        let now = now_ms();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            lang: lang.into(),
            lemma: lemma.into(),
            sense_key: normalize_sense_key(gloss),
            gloss: gloss.into(),
            direction,
            rating: rating.clamp(1, 4),
            selection: None,
            occurred_at_ms: now,
            created_at_ms: now,
        }
    }

    /// Builder form: the reviewer stamps how it chose the card.
    pub fn with_selection(mut self, selection: Selection) -> Self {
        self.selection = Some(selection);
        self
    }
}

/// Normalize a free-text gloss label into a stable sense key so "to carry",
/// "To carry " and "carry" name one sense. Lowercase, trim, strip ONE leading
/// English function word ("to/a/an/the").
pub fn normalize_sense_key(gloss: &str) -> String {
    let lower = gloss.trim().to_lowercase();
    for prefix in ["to ", "a ", "an ", "the "] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let rest = rest.trim();
            if !rest.is_empty() {
                return rest.to_string();
            }
        }
    }
    lower
}

/// Sense key of the placeholder pair that accumulates bare-only history for a
/// lemma before any gloss label has been seen. Never presented directly: at
/// session time it triggers fallback gloss generation, and its state seeds
/// the first real pair (word-form familiarity transfers).
pub const UNKNOWN_SENSE: &str = "";

/// Per-card FSRS memory state (derived by replay, never stored).
#[derive(
    Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize,
)]
pub struct PairState {
    /// Stability: days until retrievability decays to 90%.
    pub stability: f64,
    /// Difficulty in [1, 10].
    pub difficulty: f64,
    /// Last reinforcement instant the forgetting curve decays from.
    pub anchor_ms: i64,
    /// Explicit reviewer ratings folded into this state.
    pub reviews: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PairKey {
    pub direction: Direction,
}

/// Full pair identity: lemma + sense + direction.
pub type CardKey = (String, String, Direction);

/// Retrievability of a state at `now_ms` — the probability of successful
/// recall, decaying along the FSRS-4.5 power curve from the anchor.
pub fn retrievability(state: &PairState, now_ms: i64) -> f64 {
    let elapsed_days =
        ((now_ms - state.anchor_ms).max(0)) as f64 / DAY_MS as f64;
    (1.0 + FACTOR * elapsed_days / state.stability.max(0.1)).powf(DECAY)
}

fn initial_stability(rating: u8) -> f64 {
    FSRS_WEIGHTS[(rating.clamp(1, 4) - 1) as usize].max(0.1)
}

fn initial_difficulty(rating: u8) -> f64 {
    let g = rating.clamp(1, 4) as f64;
    (FSRS_WEIGHTS[4] - (g - 3.0) * FSRS_WEIGHTS[5]).clamp(1.0, 10.0)
}

fn next_difficulty(d: f64, rating: u8) -> f64 {
    let g = rating.clamp(1, 4) as f64;
    let shifted = d - FSRS_WEIGHTS[6] * (g - 3.0);
    // Mean reversion toward D0(Easy) keeps difficulty from saturating.
    (FSRS_WEIGHTS[7] * initial_difficulty(4)
        + (1.0 - FSRS_WEIGHTS[7]) * shifted)
        .clamp(1.0, 10.0)
}

/// FSRS-4.5 stability-increase factor for a successful review at
/// retrievability `r`. > 1; → 1 as r → 1 (the built-in spacing effect: a
/// just-seen card gains ~nothing).
fn stability_increase(s: f64, d: f64, r: f64, rating: u8) -> f64 {
    let hard_penalty = if rating == 2 { FSRS_WEIGHTS[15] } else { 1.0 };
    let easy_bonus = if rating == 4 { FSRS_WEIGHTS[16] } else { 1.0 };
    1.0 + FSRS_WEIGHTS[8].exp()
        * (11.0 - d)
        * s.max(0.1).powf(-FSRS_WEIGHTS[9])
        * ((FSRS_WEIGHTS[10] * (1.0 - r)).exp() - 1.0)
        * hard_penalty
        * easy_bonus
}

/// Post-lapse stability (rating = Again). Always ≤ the current stability.
fn lapse_stability(s: f64, d: f64, r: f64) -> f64 {
    let sf = FSRS_WEIGHTS[11]
        * d.powf(-FSRS_WEIGHTS[12])
        * ((s + 1.0).powf(FSRS_WEIGHTS[13]) - 1.0)
        * (FSRS_WEIGHTS[14] * (1.0 - r)).exp();
    sf.clamp(0.1, s.max(0.1))
}

/// What a non-graded event does to a card's memory state.
///
/// Introduced when hover-gloss stopped being reinforcement (2026-08-18): the
/// two shapes share all of [`LemmaCards::touch`]'s sense routing and none of
/// its arithmetic, so the fork belongs in the payload rather than in a ninth
/// boolean argument.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum ImplicitEffect {
    /// Fractional Good-review growth — the shape every passive encounter had
    /// before hover-gloss was split out.
    Reinforce {
        weight: f64,
        full_anchor_reset: bool,
        difficulty_step: f64,
        scale_by_retrievability: bool,
    },
    /// Fraction `lambda` of an "Again". Only a hover held past
    /// [`HOVER_LAPSE_MIN_DWELL_MS`] earns this.
    Lapse { lambda: f64 },
}

impl PairState {
    /// Seed state for a card first met through a passive encounter (no grade
    /// observed): `seed_stability` days, medium difficulty.
    ///
    /// `seed_stability` was hard-coded to `initial_stability(1)` until SV-23
    /// found it to be the dominant term in predictions about passively-met
    /// words — see `DepthWeights::passive_seed_stability`.
    fn seeded_at(at_ms: i64, seed_stability: f64) -> Self {
        Self {
            stability: seed_stability.max(0.01),
            difficulty: initial_difficulty(3),
            anchor_ms: at_ms,
            reviews: 0,
        }
    }

    /// Full FSRS-4.5 update from an explicit grade.
    fn apply_review(&mut self, rating: u8, at_ms: i64) {
        if self.reviews == 0 {
            // First graded review replaces the encounter-seeded guess with
            // the grade-derived initial state (standard FSRS first review).
            self.stability = initial_stability(rating);
            self.difficulty = initial_difficulty(rating);
        } else {
            let r = retrievability(self, at_ms);
            self.difficulty = next_difficulty(self.difficulty, rating);
            self.stability = if rating == 1 {
                lapse_stability(self.stability, self.difficulty, r)
            } else {
                self.stability
                    * stability_increase(
                        self.stability,
                        self.difficulty,
                        r,
                        rating,
                    )
            };
        }
        self.anchor_ms = at_ms;
        self.reviews += 1;
    }

    /// Depth-weighted implicit reinforcement: fractional Good-review
    /// stability growth; anchor reset full or partial; difficulty untouched
    /// unless `difficulty_step` > 0 (hover).
    fn apply_implicit(
        &mut self,
        weight: f64,
        full_anchor_reset: bool,
        difficulty_step: f64,
        at_ms: i64,
        scale_by_retrievability: bool,
    ) {
        if at_ms <= self.anchor_ms {
            return; // out-of-order or duplicate-instant event: no decay elapsed
        }
        let r = retrievability(self, at_ms);
        // A bare exposure is a retrieval we did not observe. `r` is the
        // model's own estimate that it succeeded, so it is the honest
        // multiplier — the same one the anchor uses below.
        //
        // Note the resulting curve is deliberately humped rather than
        // monotonic: `stability_increase` shrinks toward 1 as r → 1, so a word
        // you certainly knew gains little (there was nothing to strengthen),
        // and a word you certainly didn't gains little (you probably never
        // retrieved it). The credit peaks in between, where the retrieval was
        // both effortful and probably successful.
        let effective = if scale_by_retrievability {
            weight * r
        } else {
            weight
        };
        let sinc = stability_increase(self.stability, self.difficulty, r, 3);
        self.stability *= 1.0 + effective * (sinc - 1.0);
        if difficulty_step > 0.0 {
            // Fraction of the "Again" D-step: Again shifts D by +2·w6.
            self.difficulty = (self.difficulty
                + difficulty_step * 2.0 * FSRS_WEIGHTS[6])
                .clamp(1.0, 10.0);
        }
        if full_anchor_reset {
            self.anchor_ms = at_ms;
        } else {
            // Bare exposure: the clock resets only with probability ≈ R that
            // the user actually retrieved the meaning — move the anchor
            // toward now by that fraction.
            self.anchor_ms += ((at_ms - self.anchor_ms) as f64 * r) as i64;
        }
    }

    /// A hover held long enough to be a real lookup: `lambda` of an "Again".
    ///
    /// Stability moves toward the value an explicit rating-1 would produce —
    /// the SAME [`lapse_stability`] the graded path uses, so λ = 1 is exactly a
    /// lapse and λ = 0 is exactly no change — and difficulty rises by the same
    /// fraction of the Again step. The anchor resets fully: unlike a bare
    /// encounter there is no doubt the word was processed, since the user
    /// asked for its meaning.
    ///
    /// `reviews` is deliberately NOT incremented. This is an encounter, not a
    /// graded review: counting it would let a hover masquerade as a rating in
    /// [`ReviewObservation`], and the trainer would then be fitting the depth
    /// weights against a label derived from the very signal they weight.
    fn apply_hover_lapse(&mut self, lambda: f64, at_ms: i64) {
        if at_ms <= self.anchor_ms {
            return; // out-of-order or duplicate-instant event
        }
        let r = retrievability(self, at_ms);
        let lapsed = lapse_stability(self.stability, self.difficulty, r);
        self.stability =
            (self.stability + lambda * (lapsed - self.stability)).max(0.01);
        self.difficulty =
            (self.difficulty + lambda * 2.0 * FSRS_WEIGHTS[6]).clamp(1.0, 10.0);
        self.anchor_ms = at_ms;
    }

    fn apply_effect(&mut self, effect: ImplicitEffect, at_ms: i64) {
        match effect {
            ImplicitEffect::Reinforce {
                weight,
                full_anchor_reset,
                difficulty_step,
                scale_by_retrievability,
            } => self.apply_implicit(
                weight,
                full_anchor_reset,
                difficulty_step,
                at_ms,
                scale_by_retrievability,
            ),
            ImplicitEffect::Lapse { lambda } => {
                self.apply_hover_lapse(lambda, at_ms)
            }
        }
    }
}

/// One graded review paired with what the model predicted just before it —
/// SV-23's unit of training data.
///
/// There is no feature vector here on purpose. The "features" of this
/// observation are the card's entire prior event history; `predicted_r` is
/// that history compressed through the memory simulator under one particular
/// [`DepthWeights`]. Change the weights and every `predicted_r` changes;
/// `recalled` never does. That asymmetry is the whole fit.
#[derive(Debug, Clone, PartialEq)]
pub struct ReviewObservation {
    pub review_id: String,
    pub lemma: String,
    /// Normalized sense the rating resolved to.
    pub sense_key: String,
    pub direction: Direction,
    pub occurred_at_ms: i64,
    /// Model-predicted recall probability immediately before the rating.
    ///
    /// `None` when the card had no prior state, which is NOT the same as
    /// "predicted 1.0": with nothing to decay from, retrievability is 1.0 by
    /// construction rather than by inference. Such rows carry no information
    /// about the weights and must be excluded from any fit — see
    /// [`LemmaCards::prior_state_for`].
    pub predicted_r: Option<f64>,
    /// Explicit ratings already folded into the card before this one. `0`
    /// marks a card's first rating — the observations where the pre-review
    /// state is built purely from implicit encounters, and therefore the ones
    /// most informative about the depth weights.
    pub prior_reviews: u32,
    pub rating: u8,
    /// The label: `rating >= 2`. Grades 2–4 are all successful recalls in
    /// FSRS's semantics; the grade only modulates the stability update.
    pub recalled: bool,
    /// Stability (days) the prediction was made from. `None` with no prior
    /// state.
    pub stability: Option<f64>,
    /// Days between the card's anchor and this rating.
    ///
    /// Recorded because `predicted_r` is a function of exactly these two
    /// numbers, and when a model is miscalibrated it matters enormously which
    /// one is responsible: an inflated stability is a depth-weight problem,
    /// while a near-zero elapsed time is an ANCHOR problem — and the anchor
    /// reset is not governed by any depth weight (see `apply_implicit`).
    pub elapsed_days: Option<f64>,
}

impl ReviewObservation {
    /// Grouping key for cross-validation — the card, since a card's later
    /// reviews depend on its earlier ones and must not straddle a fold.
    pub fn card_key(&self) -> (String, String, Direction) {
        (self.lemma.clone(), self.sense_key.clone(), self.direction)
    }
}

/// One card of a lemma: its per-sense states in one direction.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct LemmaCards {
    /// sense_key → state.
    pub senses: HashMap<String, PairState>,
    /// sense_key → encounters attributed (proficiency weights).
    pub exposure: HashMap<String, u64>,
    /// sense_key → the most recent raw label seen for that sense.
    pub labels: HashMap<String, String>,
}

/// How many SENTENCES one surface form keeps.
///
/// More than one because a word met in only ever one form — the common case
/// for anything but a verb — would otherwise be frozen on a single example
/// line forever, which is precisely where rotation is most wanted.
pub const MAX_LINES_PER_FORM: usize = 3;

/// How many encounter refs a card keeps in total, spent breadth-first across
/// forms. No separate cap on forms is needed: a breadth-first budget of 8 can
/// never hold more than 8 of them.
pub const MAX_FORM_REFS: usize = 8;

/// One encounter behind a card — what to PROMPT with, as opposed to the lemma
/// the card is keyed and scheduled by.
#[derive(
    Debug, Clone, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize,
)]
pub struct EncounterRef {
    /// The surface as captured: `mía`, not `mío`.
    pub surface: String,
    /// Provenance, verbatim from the encounter (`episode:<id>:line:<n>`,
    /// `ambient:Spotify`, …). Kept as the opaque string it is — deciding which
    /// sources address a retrievable line is the caller's business, not the
    /// scheduler's.
    pub source: Option<String>,
    /// When, so a caller can say "heard 3 days ago".
    pub at_ms: i64,
}

/// Indices into `variants`, breadth-first over FORMS: every form's newest
/// line, then every form's second-newest, and so on.
///
/// `offset` selects the starting FORM — not the starting position — so a
/// caller's day/user seed can rotate where the walk begins without breaking
/// the breadth-first guarantee. Rotating the flat slice instead would open
/// mid-form and show the same surface twice before ever reaching the third.
///
/// Storage order stays grouped by form (which is what `lemma_form.position`
/// means on disk); the interleave is a read-time view. Returns a permutation
/// of every index — empty in, empty out.
pub fn rotation_order(variants: &[EncounterRef], offset: u64) -> Vec<usize> {
    let groups =
        group_by_surface(variants.iter().enumerate(), |(_, v)| &v.surface);
    let width = groups.len();
    if width == 0 {
        return Vec::new();
    }
    let start = (offset % width as u64) as usize;
    let depth = groups.iter().map(Vec::len).max().unwrap_or(0);

    let mut order = Vec::with_capacity(variants.len());
    for rank in 0..depth {
        for k in 0..width {
            if let Some(&(i, _)) = groups[(start + k) % width].get(rank) {
                order.push(i);
            }
        }
    }
    order
}

/// Partition an iterator into runs sharing a surface, preserving both the
/// order the surfaces first appear and the order of items within each.
///
/// Linear scan rather than a map: a lemma holds at most [`MAX_FORM_REFS`]
/// refs, and hashing to save a handful of string compares would cost the
/// insertion order this relies on.
fn group_by_surface<T>(
    items: impl Iterator<Item = T>,
    surface_of: impl Fn(&T) -> &str,
) -> Vec<Vec<T>> {
    let mut groups: Vec<Vec<T>> = Vec::new();
    for item in items {
        match groups
            .iter_mut()
            .find(|g| surface_of(&g[0]) == surface_of(&item))
        {
            Some(g) => g.push(item),
            None => groups.push(vec![item]),
        }
    }
    groups
}

/// Add one encounter to a lemma's refs, keeping the storage invariants:
/// grouped by surface, the just-met surface's group first, newest line first
/// within a group, at most [`MAX_LINES_PER_FORM`] lines per surface.
///
/// Deduplication is on `(surface, source)` — the LINE — not on the surface
/// alone. A second slot exists precisely so a form can offer a second
/// sentence; meeting the same line again refreshes its instant instead.
fn push_encounter(variants: &mut Vec<EncounterRef>, fresh: EncounterRef) {
    let mut group: Vec<EncounterRef> = Vec::with_capacity(MAX_LINES_PER_FORM);
    let mut rest: Vec<EncounterRef> = Vec::with_capacity(variants.len());
    for v in variants.drain(..) {
        if v.surface == fresh.surface {
            // The same line met again: drop the stale copy, the fresh one
            // goes to the front of the group below with the newer instant.
            if v.source != fresh.source {
                group.push(v);
            }
        } else {
            rest.push(v);
        }
    }
    group.insert(0, fresh);
    group.truncate(MAX_LINES_PER_FORM);
    variants.extend(group);
    variants.extend(rest);
    trim_to_budget(variants);
}

/// Spend [`MAX_FORM_REFS`] breadth-first across forms: drop a form's Nth line
/// before any form's (N−1)th.
///
/// Plain truncation would evict a whole rarely-met form to keep a third copy
/// of a common one, which is backwards — the rotation's primary axis is the
/// form, and a form with no line at all cannot be shown.
fn trim_to_budget(variants: &mut Vec<EncounterRef>) {
    if variants.len() <= MAX_FORM_REFS {
        return;
    }
    let groups = group_by_surface(variants.drain(..), |v| &v.surface);
    let mut keep = vec![0usize; groups.len()];
    let mut spent = 0;
    'budget: for rank in 0..MAX_LINES_PER_FORM {
        for (gi, g) in groups.iter().enumerate() {
            if g.len() > rank {
                keep[gi] = rank + 1;
                spent += 1;
                if spent == MAX_FORM_REFS {
                    break 'budget;
                }
            }
        }
    }
    // Rebuild grouped, not interleaved: storage order is what
    // `lemma_form.position` means on disk. The interleave is `rotation_order`.
    for (mut g, n) in groups.into_iter().zip(keep) {
        g.truncate(n);
        variants.extend(g);
    }
}

/// Sources where a reveal is a TAP, and therefore deliberate by construction
/// (SV-10).
///
/// The dwell gate above exists to separate a held hover from a cursor that
/// crossed a word by accident — a distinction a pointing device forces on us
/// and a tap does not have. In a scene the learner reaches for a specific word
/// and asks what it means; there is no accidental variant of that gesture, so
/// there is nothing for a dwell threshold to decide. Requiring one would mean
/// either dropping the clearest failure signal in the log or having the client
/// invent a measurement it never took.
///
/// Routed on the source string for the same reason [`DepthWeights::
/// bare_for_source`] is: it reclassifies an immutable log for free, with no
/// new Level-1 context for an older reader to reject.
fn is_deliberate_reveal(source: Option<&str>) -> bool {
    source.is_some_and(|s| s.starts_with("chat:"))
}

/// The scene a `chat:<modality>:<sceneId>` source names — everything after
/// the modality, so an id containing `:` survives.
fn scene_of(source: Option<&str>) -> &str {
    source
        .and_then(|s| s.splitn(3, ':').nth(2))
        .unwrap_or_default()
}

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
    /// Replay one language's streams into per-card states. `lemmatize` maps a
    /// surface encounter to its lemma (`None` drops noise — same seam as
    /// `vocab::report_over`). Events are processed in `occurred_at_ms` order.
    ///
    /// Consumes bare/glossed/hover encounters (implicit) + review events
    /// (full FSRS). `review_*`-context encounters are IGNORED here — they
    /// exist so exposure counting sees reviewer activity; the grade already
    /// carries the update (no double-count).
    pub fn fold(
        lang: &str,
        encounters: &[TokenEncounter],
        reviews: &[ReviewEvent],
        weights: DepthWeights,
        lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
    ) -> Deck {
        let mut deck = Deck::default();
        deck.fold_more(lang, encounters, reviews, weights, lemmatize);
        deck
    }

    /// [`Self::fold`], additionally returning one [`ReviewObservation`] per
    /// graded review: what the model predicted *immediately before* the rating
    /// was applied, beside what the user actually did.
    ///
    /// This is SV-23's training seam, and it is deliberately the SAME replay
    /// production uses rather than a parallel implementation — a trainer that
    /// fits one model while the app ships another is worse than no trainer.
    /// Both entry points run [`Self::fold_more`]; `fold` just drops what it
    /// returns.
    pub fn fold_with_observations(
        lang: &str,
        encounters: &[TokenEncounter],
        reviews: &[ReviewEvent],
        weights: DepthWeights,
        lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
    ) -> (Deck, Vec<ReviewObservation>) {
        let mut deck = Deck::default();
        let observations =
            deck.fold_more(lang, encounters, reviews, weights, lemmatize);
        (deck, observations)
    }

    /// Apply MORE events to an already-folded deck (SV-26's delta path).
    ///
    /// **Precondition: every event here must be at or after the last instant
    /// already folded.** The fold is a replay in `occurred_at_ms` order, and
    /// FSRS is path-dependent — a backdated event must be replayed in its true
    /// position, which means rebuilding. Callers detect that case and re-fold
    /// from scratch rather than calling this; `delta_fold_tests` pins both the
    /// equivalence when the precondition holds and the divergence when it does
    /// not, so the guard stays load-bearing.
    ///
    /// Out-of-order arrival is not hypothetical: an Anki seed import writes
    /// historical events, and a device that was offline pushes a backdated
    /// batch.
    /// Returns the [`ReviewObservation`]s produced by the events applied in
    /// THIS call — SV-23's training seam. Callers that only want the deck
    /// ignore the return value.
    pub fn fold_more(
        &mut self,
        lang: &str,
        encounters: &[TokenEncounter],
        reviews: &[ReviewEvent],
        weights: DepthWeights,
        lemmatize: impl Fn(&TokenEncounter) -> Option<String>,
    ) -> Vec<ReviewObservation> {
        enum Ev<'a> {
            Enc(&'a TokenEncounter, String),
            Rev(&'a ReviewEvent),
        }
        let mut timeline: Vec<(i64, Ev)> = Vec::new();
        for e in encounters.iter().filter(|e| e.lang == lang) {
            if matches!(
                e.encounter_context,
                EncounterContext::ReviewComprehension
                    | EncounterContext::ReviewProduction
            ) {
                continue;
            }
            // A corrupt instant is worse than a missing one: it does not just
            // fail to help, it actively destroys the pair's memory state.
            if !plausible_instant(e.occurred_at_ms) {
                continue;
            }
            let Some(lemma) = lemmatize(e) else { continue };
            timeline.push((e.occurred_at_ms, Ev::Enc(e, lemma)));
        }
        for r in reviews.iter().filter(|r| r.lang == lang) {
            if !plausible_instant(r.occurred_at_ms) {
                continue;
            }
            timeline.push((r.occurred_at_ms, Ev::Rev(r)));
        }
        // Stable sort: same-instant events keep stream order (encounters
        // before reviews only by construction of the Vec, which is fine).
        timeline.sort_by_key(|(at, _)| *at);

        // Drop a card's own audio playback from the events that reinforce it
        // before that same card is graded (SV-23).
        //
        // The reviewer writes a `ReviewAudio` encounter when it reads the card
        // word aloud, timestamped a few seconds BEFORE the rating — measured
        // median 4.0 s, p90 9.4 s. Sorted into the timeline it lands ahead of
        // the rating and moves the card's anchor to "just now", so the model
        // predicts near-certain recall for the very attempt that playback was
        // part of. Measured on the real log: 95 of the 97 reviews the model
        // called at ~95% confidence had their audio played seconds earlier, and
        // the user recalled 28% of them.
        //
        // This is not the label leaking — it is the model treating *being
        // prompted* as evidence of memory. The word read aloud IS the question.
        // `review_comprehension` / `review_production` encounters are already
        // skipped above for the same reason (the paired ReviewEvent carries the
        // update); `ReviewAudio` reached the same trap by a different route.
        //
        // Only the playbacks tied to a rating are dropped. A replay the user
        // asks for outside a review is real listening exposure and still
        // counts.
        {
            let mut rating_times: HashMap<&str, Vec<i64>> = HashMap::new();
            for (at, ev) in timeline.iter() {
                if let Ev::Rev(r) = ev {
                    rating_times.entry(r.lemma.as_str()).or_default().push(*at);
                }
            }
            timeline.retain(|(at, ev)| match ev {
                Ev::Enc(e, lemma)
                    if e.encounter_context == EncounterContext::ReviewAudio =>
                {
                    !rating_times.get(lemma.as_str()).is_some_and(|times| {
                        times.iter().any(|t| {
                            *t >= *at && *t - *at < PROMPT_AUDIO_WINDOW_MS
                        })
                    })
                }
                _ => true,
            });
        }

        // Bound as `deck` so the replay below reads identically whether it is
        // starting from empty or continuing an existing deck.
        let deck = self;
        let mut observations: Vec<ReviewObservation> = Vec::new();
        for (at, ev) in timeline {
            // The one lemma this event can move across the maturity line,
            // sampled before the event so the transition can be detected after.
            let touched = match &ev {
                Ev::Enc(_, lemma) => lemma.clone(),
                Ev::Rev(r) => r.lemma.clone(),
            };
            match ev {
                Ev::Enc(e, lemma) => {
                    let (upper, total) =
                        deck.surface_case.entry(lemma.clone()).or_default();
                    if e.surface
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_uppercase())
                    {
                        *upper += 1;
                    }
                    *total += 1;

                    // What the learner met in the WILD. The reviewer posts its
                    // own card audio and line replay back as encounters, with a
                    // `review:tts`/`review:clip` source that addresses no line;
                    // as the freshest encounter of the exact word under review
                    // they would head that card's rotation forever with the
                    // bare lemma and no sentence. They are still real contact,
                    // so only the prompt bookkeeping skips them — exposure,
                    // stability and `surface_case` are untouched. Scene lines
                    // are excluded for a different reason than the reviewer's
                    // own playback: they are GENERATED. A flashcard's example
                    // sentence is a quality-sensitive surface, and a model's
                    // improvisation is not the same evidence as a line the
                    // learner actually met in the wild. Revisit once the
                    // generated text has earned that trust.
                    let generated = e
                        .source
                        .as_deref()
                        .is_some_and(|s| s.starts_with("chat:"));
                    if !generated
                        && !matches!(
                            e.encounter_context,
                            EncounterContext::ReviewAudio
                                | EncounterContext::LineIncidental
                        )
                    {
                        // The timeline is sorted, so "newest first" needs no
                        // timestamp comparison — the freshest is whatever
                        // arrived last. Caps are re-applied on every event,
                        // never batched: `fold_more` replays a tail onto a
                        // restored deck, and a deferred trim would make
                        // `fold(a ++ b)` and `fold(a).fold_more(b)` disagree.
                        push_encounter(
                            deck.encountered_as
                                .entry(lemma.clone())
                                .or_default(),
                            EncounterRef {
                                surface: e.surface.clone(),
                                source: e.source.clone(),
                                at_ms: at,
                            },
                        );
                    }

                    // `scale_by_retrievability` is true only for the unaided
                    // contexts, where we are guessing whether a retrieval
                    // happened at all.
                    let (weight, full_reset, d_step, sense, scale_by_r) =
                        match e.encounter_context {
                            // SV-23: which unaided weight depends on HOW the
                            // word arrived — read on screen, heard in ambient
                            // audio, or heard again in the re-listen player.
                            // Routed on the source prefix at Level 2 so the
                            // whole existing log reclassifies without touching
                            // an immutable row.
                            EncounterContext::Bare => (
                                weights.bare_for_source(e.source.as_deref()),
                                false,
                                0.0,
                                None,
                                true,
                            ),
                            // Heard, not shown. Same shape as bare — unaided,
                            // and scaled by retrievability because we are
                            // inferring whether a retrieval happened.
                            EncounterContext::ReviewAudio => {
                                (weights.review_audio, false, 0.0, None, true)
                            }
                            EncounterContext::LineIncidental => (
                                weights.line_incidental,
                                false,
                                0.0,
                                None,
                                true,
                            ),
                            EncounterContext::Glossed => (
                                weights.glossed,
                                true,
                                0.0,
                                e.gloss.as_deref(),
                                false,
                            ),
                            EncounterContext::HoverGlossed => (
                                weights.hover_glossed,
                                true,
                                weights.hover_difficulty_step,
                                e.gloss.as_deref(),
                                false,
                            ),
                            _ => unreachable!("review contexts filtered above"),
                        };
                    // A hover the user HELD is not reinforcement at all — it
                    // is the clearest evidence in the log that recall failed,
                    // and it applies a fraction of an "Again" instead
                    // (2026-08-18).
                    //
                    // The dwell gate is what makes flipping the sign safe. A
                    // reveal with no measured dwell keeps the pre-2026-08
                    // treatment, and that covers three cases on purpose: the
                    // entire existing log (immutable, and full of accidental
                    // cursor crossings), clients too old to measure it, and
                    // reveals the user mined from — where the gesture was
                    // collection, not failure.
                    let scene_tap =
                        matches!(
                            e.encounter_context,
                            EncounterContext::HoverGlossed
                        ) && is_deliberate_reveal(e.source.as_deref());
                    if scene_tap {
                        let scene = scene_of(e.source.as_deref()).to_string();
                        if !deck.scene_lapses.insert((lemma.clone(), scene)) {
                            continue;
                        }
                    }
                    let effect = if matches!(
                        e.encounter_context,
                        EncounterContext::HoverGlossed
                    ) && (e
                        .hover_dwell_ms
                        .is_some_and(|ms| ms >= HOVER_LAPSE_MIN_DWELL_MS)
                        || is_deliberate_reveal(e.source.as_deref()))
                    {
                        ImplicitEffect::Lapse {
                            lambda: weights.hover_lapse,
                        }
                    } else {
                        ImplicitEffect::Reinforce {
                            weight,
                            full_anchor_reset: full_reset,
                            difficulty_step: d_step,
                            scale_by_retrievability: scale_by_r,
                        }
                    };
                    // Receptive input reinforces both directions of the pair
                    // (documented simplification; the depth hierarchy is
                    // unaffected). A lapse likewise applies to both: failing to
                    // recognise a word is not evidence you could produce it.
                    for dir in [Direction::Comprehension, Direction::Production]
                    {
                        let cards =
                            deck.cards.entry((lemma.clone(), dir)).or_default();
                        cards.touch(
                            sense,
                            e.gloss.as_deref(),
                            effect,
                            at,
                            weights.passive_seed_stability,
                        );
                    }
                }
                Ev::Rev(r) => {
                    deck.review_day_words.insert((
                        r.occurred_at_ms.div_euclid(DAY_MS),
                        r.lemma.clone(),
                    ));
                    let cards = deck
                        .cards
                        .entry((r.lemma.clone(), r.direction))
                        .or_default();
                    // READ BEFORE WRITE. The prediction must see only events
                    // strictly earlier than this rating; computing it after
                    // `cards.review` would leak the answer into the feature
                    // and produce a beautiful, meaningless loss curve.
                    let key = LemmaCards::review_key(&r.sense_key, &r.gloss);
                    let prior = cards.prior_state_for(&key);
                    observations.push(ReviewObservation {
                        review_id: r.id.clone(),
                        lemma: r.lemma.clone(),
                        sense_key: key,
                        direction: r.direction,
                        occurred_at_ms: at,
                        predicted_r: prior.map(|s| retrievability(&s, at)),
                        prior_reviews: prior.map(|s| s.reviews).unwrap_or(0),
                        rating: r.rating,
                        recalled: r.rating >= 2,
                        stability: prior.map(|s| s.stability),
                        elapsed_days: prior.map(|s| {
                            (at - s.anchor_ms).max(0) as f64 / DAY_MS as f64
                        }),
                    });
                    cards.review(
                        &r.sense_key,
                        &r.gloss,
                        r.rating,
                        at,
                        weights.passive_seed_stability,
                    );
                    // Cross-direction implicit reinforcement.
                    let (w, _) = match r.direction {
                        Direction::Comprehension => {
                            (weights.cross_from_comprehension, ())
                        }
                        Direction::Production => {
                            (weights.cross_from_production, ())
                        }
                    };
                    let sibling = deck
                        .cards
                        .entry((r.lemma.clone(), r.direction.sibling()))
                        .or_default();
                    // Cross-direction reinforcement from an EXPLICIT rating:
                    // the retrieval is observed, so no probability discount.
                    sibling.touch(
                        Some(&r.gloss),
                        Some(&r.gloss),
                        ImplicitEffect::Reinforce {
                            weight: w,
                            full_anchor_reset: true,
                            difficulty_step: 0.0,
                            scale_by_retrievability: false,
                        },
                        at,
                        weights.passive_seed_stability,
                    );
                }
            }
            deck.note_maturity(&touched, at);
        }
        observations
    }

    /// Record a crossing of the maturity line for one lemma, if this event
    /// caused one. Called after every folded event, from inside the replay —
    /// which is the only place the instant of a crossing is knowable.
    ///
    /// Why the fold and not a read: maturity is a step function whose edges
    /// are events, so "when did this word become known?" is answerable exactly
    /// here and NOWHERE else without replaying the log again. Replaying it
    /// again — four times, once per gain window — is precisely what this
    /// retires (SV-26).
    fn note_maturity(&mut self, lemma: &str, at: i64) {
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

impl LemmaCards {
    /// Route an implicit event to its sense pair(s); seed states on first
    /// contact, seeding new real senses from the UNKNOWN_SENSE placeholder so
    /// pre-gloss word-form familiarity transfers. Crate-visible for the SV-30
    /// simulation, which replays the fold's cross-direction review touch.
    pub(crate) fn touch(
        &mut self,
        sense: Option<&str>,
        label: Option<&str>,
        effect: ImplicitEffect,
        at_ms: i64,
        seed_stability: f64,
    ) {
        match sense {
            Some(raw) => {
                let key = normalize_sense_key(raw);
                if let Some(l) = label {
                    self.labels.insert(key.clone(), l.trim().to_string());
                }
                *self.exposure.entry(key.clone()).or_default() += 1;
                let seed = self.seed_for(&key, at_ms, seed_stability);
                let state = self.senses.entry(key).or_insert(seed);
                state.apply_effect(effect, at_ms);
            }
            None => {
                // Bare: no sense info — reinforce every known pair, or the
                // placeholder when none exist yet.
                if self.senses.is_empty() {
                    self.senses.insert(
                        UNKNOWN_SENSE.to_string(),
                        PairState::seeded_at(at_ms, seed_stability),
                    );
                    *self
                        .exposure
                        .entry(UNKNOWN_SENSE.to_string())
                        .or_default() += 1;
                    return;
                }
                for (key, state) in self.senses.iter_mut() {
                    *self.exposure.entry(key.clone()).or_default() += 1;
                    state.apply_effect(effect, at_ms);
                }
            }
        }
    }

    fn review(
        &mut self,
        sense_key: &str,
        gloss: &str,
        rating: u8,
        at_ms: i64,
        seed_stability: f64,
    ) {
        let key = Self::review_key(sense_key, gloss);
        self.labels.insert(key.clone(), gloss.trim().to_string());
        *self.exposure.entry(key.clone()).or_default() += 1;
        let seed = self.seed_for(&key, at_ms, seed_stability);
        let state = self.senses.entry(key).or_insert(seed);
        state.apply_review(rating, at_ms);
    }

    fn seed_for(
        &self,
        key: &str,
        at_ms: i64,
        seed_stability: f64,
    ) -> PairState {
        self.prior_state_for(key)
            .unwrap_or_else(|| PairState::seeded_at(at_ms, seed_stability))
    }

    /// The state a review of `key` will actually update, or `None` when the
    /// card has no history at all.
    ///
    /// `None` is the signal SV-23's trainer needs: with no prior state,
    /// [`Self::seed_for`] hands back a state anchored at *now*, so
    /// retrievability is exactly 1.0 — a structural artifact, not a
    /// prediction, and a lapse against it would contribute a near-infinite
    /// log-loss. Written as the one source of truth for both, so the trainer's
    /// notion of "prior state" cannot drift from the scheduler's.
    pub(crate) fn prior_state_for(&self, key: &str) -> Option<PairState> {
        if let Some(state) = self.senses.get(key) {
            return Some(*state);
        }
        if key != UNKNOWN_SENSE {
            // Word-form familiarity transfers from the bare-only placeholder.
            if let Some(placeholder) = self.senses.get(UNKNOWN_SENSE) {
                return Some(*placeholder);
            }
        }
        None
    }

    /// The sense key a [`ReviewEvent`] resolves to — the same normalization
    /// [`Self::review`] applies, exposed so the trainer can look up the
    /// pre-review state without duplicating the rule.
    pub(crate) fn review_key(sense_key: &str, gloss: &str) -> String {
        normalize_sense_key(if sense_key.is_empty() {
            gloss
        } else {
            sense_key
        })
    }

    /// Has a MEANING ever been presented for this card — a glossed or
    /// hover-glossed encounter carrying its label, or a graded review? Bare
    /// exposure only ever creates the [`UNKNOWN_SENSE`] placeholder, so a card
    /// whose senses are placeholder-only has been *heard*, never *understood*.
    ///
    /// The distinction matters because retrievability describes a memory's
    /// decay — and a form-meaning memory that was never formed has nothing to
    /// decay. A bare-only card's high `retrievability` says "you heard this
    /// recently", not "you know what it means"; the founder's report was five
    /// words suppressed as ~100% recall that he could not understand, all of
    /// them heard minutes earlier with no gloss ever shown. Callers deciding
    /// whether a learner KNOWS a word (the gloss decision) must gate on this;
    /// callers measuring familiarity or scheduling review need not.
    pub fn meaning_presented(&self) -> bool {
        self.senses.keys().any(|k| k != UNKNOWN_SENSE)
    }

    /// The presentable senses: real ones when any exist (placeholder hidden),
    /// capped to the top `cap` by exposure count.
    pub fn presentable_senses(&self, cap: usize) -> Vec<(&str, &PairState)> {
        let mut real: Vec<(&str, &PairState)> = self
            .senses
            .iter()
            .filter(|(k, _)| k.as_str() != UNKNOWN_SENSE)
            .map(|(k, s)| (k.as_str(), s))
            .collect();
        if real.is_empty() {
            return self
                .senses
                .get(UNKNOWN_SENSE)
                .map(|s| vec![(UNKNOWN_SENSE, s)])
                .unwrap_or_default();
        }
        real.sort_by(|a, b| {
            let ea = self.exposure.get(a.0).copied().unwrap_or(0);
            let eb = self.exposure.get(b.0).copied().unwrap_or(0);
            eb.cmp(&ea).then_with(|| a.0.cmp(b.0))
        });
        real.truncate(cap);
        real
    }
}

/// Max senses presented per word — the issue's "double- or triple-card".
pub const SENSE_CAP: usize = 3;

/// Retention target used to size the backlog (FSRS's desired-retention
/// convention).
pub const DESIRED_RETENTION: f64 = 0.9;

/// Stability (days) at which a card counts as **mature** — Anki's own line,
/// and the same number savi already applies to imported Anki cards
/// (`vocab::MATURE_INTERVAL_DAYS`). Anki's rule is `interval >= 21 days`, and
/// under FSRS-4.5 at [`DESIRED_RETENTION`] the interval equals the stability,
/// so the two predicates coincide. Re-stated here rather than imported so the
/// scheduler doesn't depend on the bucket module.
pub const MATURE_STABILITY_DAYS: f64 =
    crate::vocab::MATURE_INTERVAL_DAYS as f64;

/// Expected post-review stability if the card is reviewed at `at_ms`:
/// success-weighted between the Good-success update and the Again lapse.
/// This is the "benefit" term of the urgency model.
pub fn expected_post_review_stability(state: &PairState, at_ms: i64) -> f64 {
    let r = retrievability(state, at_ms);
    let success = state.stability
        * stability_increase(state.stability, state.difficulty, r, 3);
    let fail = lapse_stability(state.stability, state.difficulty, r);
    r * success + (1.0 - r) * fail
}

/// Urgency = benefit(review now) − benefit(review at the expected alternate
/// time). T_alt point-estimates the wait under random selection:
/// backlog/(throughput·2). (Exact EV over the wait distribution is future
/// work — Jensen's inequality note in docs/learning/review-algorithm.md.)
pub fn urgency(state: &PairState, now_ms: i64, t_alt_ms: i64) -> f64 {
    expected_post_review_stability(state, now_ms)
        - expected_post_review_stability(state, t_alt_ms.max(now_ms))
}

/// Deterministic expected-value review update — the simulation's stand-in for
/// [`PairState::apply_review`] when the grade is not observed (SV-30 show
/// simulation). Mirrors `apply_review`'s two branches, weighted by the
/// retrieval probability `r` at `at_ms`:
///
/// - first graded review (`reviews == 0`): the real update *replaces* the
///   encounter-seeded state with the grade's initial state, so the expectation
///   blends the Good and Again initial states rather than running the
///   seasoned-card formulas;
/// - otherwise: stability becomes [`expected_post_review_stability`] (the same
///   r-weighted success/lapse blend the urgency model already uses, computed
///   from the pre-update difficulty), and difficulty the r-weighted blend of
///   the Good and Again difficulty updates.
///
/// Anchor and review-count bookkeeping match a real review.
pub fn apply_expected_review(state: &mut PairState, at_ms: i64) {
    let r = retrievability(state, at_ms);
    if state.reviews == 0 {
        state.stability =
            r * initial_stability(3) + (1.0 - r) * initial_stability(1);
        state.difficulty =
            r * initial_difficulty(3) + (1.0 - r) * initial_difficulty(1);
    } else {
        state.stability = expected_post_review_stability(state, at_ms);
        state.difficulty = r * next_difficulty(state.difficulty, 3)
            + (1.0 - r) * next_difficulty(state.difficulty, 1);
    }
    state.anchor_ms = at_ms;
    state.reviews += 1;
}

/// One simulated watch occurrence of `lemma` at `at_ms` — the exact
/// Bare-context path of [`Deck::fold`]: both directions, `bare` weight scaled
/// by retrievability, partial anchor move, seeding the [`UNKNOWN_SENSE`]
/// placeholder on first contact. Surface/form bookkeeping (`encountered_as`,
/// `surface_case`) is skipped — the simulation never prompts with a form.
pub fn apply_watch_exposure(
    deck: &mut Deck,
    lemma: &str,
    at_ms: i64,
    weights: &DepthWeights,
) {
    for dir in [Direction::Comprehension, Direction::Production] {
        let cards = deck.cards.entry((lemma.to_string(), dir)).or_default();
        // `bare_read`: the simulation models WATCHING a show, which is the
        // on-screen unaided case.
        cards.touch(
            None,
            None,
            ImplicitEffect::Reinforce {
                weight: weights.bare_read,
                full_anchor_reset: false,
                difficulty_step: 0.0,
                scale_by_retrievability: true,
            },
            at_ms,
            weights.passive_seed_stability,
        );
    }
}

/// One simulated GLOSSED watch occurrence — the fold's Glossed-context
/// dynamics (`glossed` weight, full anchor reset, no retrievability
/// discount: the meaning was handed over, restudy is certain). The one
/// deviation from the fold: a real glossed encounter addresses the sense its
/// label named, but the simulation has no gloss text, so the touch goes
/// through the sense-less path (every existing sense, or the placeholder).
pub fn apply_glossed_exposure(
    deck: &mut Deck,
    lemma: &str,
    at_ms: i64,
    weights: &DepthWeights,
) {
    for dir in [Direction::Comprehension, Direction::Production] {
        let cards = deck.cards.entry((lemma.to_string(), dir)).or_default();
        cards.touch(
            None,
            None,
            ImplicitEffect::Reinforce {
                weight: weights.glossed,
                full_anchor_reset: true,
                difficulty_step: 0.0,
                scale_by_retrievability: false,
            },
            at_ms,
            weights.passive_seed_stability,
        );
    }
}

/// One lemma's slice of [`proficiency_map`]: exposure-weighted mean
/// retrievability of its comprehension senses, 0.0 for a lemma the deck has
/// never met. The simulation's known-% accumulator calls this per corpus
/// token, so it avoids materializing the full map every simulated day.
pub fn recall_probability(deck: &Deck, lemma: &str, now_ms: i64) -> f64 {
    let Some(cards) = deck
        .cards
        .get(&(lemma.to_string(), Direction::Comprehension))
    else {
        return 0.0;
    };
    let mut num = 0.0f64;
    let mut den = 0.0f64;
    for (key, state) in cards.senses.iter() {
        let w = (cards.exposure.get(key).copied().unwrap_or(0) + 1) as f64;
        num += w * retrievability(state, now_ms);
        den += w;
    }
    if den > 0.0 {
        num / den
    } else {
        0.0
    }
}

/// Horizon the comprehension objective evaluates at.
///
/// Chosen by sweeping H over end-to-end 90-day simulations, not by taste. The
/// metric is the share of words PASSED on their first review that are ever
/// reviewed again on a later day — production measures 6%, the shipped rule
/// reproduces 5% in simulation, and this objective reaches 64% at 90 days
/// against 26-29% at 14-30 days.
pub const REVIEW_HORIZON_DAYS: f64 = 90.0;

/// Passive occurrences enumerated when taking the expectation over `K`.
/// Beyond a couple of dozen in a window a card is saturated, so the remaining
/// probability mass is assigned the last value rather than truncated away.
const PASSIVE_K_MAX: usize = 24;

/// Everything the comprehension objective needs beyond the card itself.
///
/// Bundled rather than passed as five more arguments: `assemble_session`
/// already takes eight, and these five always travel together.
pub struct SessionScoring<'a> {
    /// Per-lemma occurrence rate in the learner's own material.
    pub values: &'a WordValue,
    /// The learner's trailing tokens-per-day, which turns a rate into an
    /// expected count over the horizon.
    pub tokens_per_day: f64,
    pub horizon_days: f64,
    pub model: EncounterModel,
    pub weights: DepthWeights,
    /// Drop cards that are not yet DUE from the ranked half — Anki's rule,
    /// `retrievability >= DESIRED_RETENTION` means "not at risk yet".
    ///
    /// The objective already scores such a card low, because there is little
    /// retrievability left to gain. What it does not do is score it ZERO: gain
    /// is multiplied by the word's value, so a very frequent word with a tiny
    /// gain can still outrank a rare word with a large one. Measured, that put
    /// **24% of every session** into cards the learner was in no danger of
    /// forgetting — time they experience, correctly, as waste.
    ///
    /// A hard gate rather than a scoring tweak because "not due" is a
    /// constraint, not a preference: reviewing early also *harms* the schedule,
    /// since FSRS grants less stability the higher retrievability was.
    ///
    /// **The exploration slice is deliberately exempt** (it is partitioned off
    /// before this applies). SV-23 draws it uniformly *including* words the
    /// model is confident about, precisely because those are the beliefs no
    /// ranked selection would ever test. Gating it would restore the closed
    /// loop that slice exists to break.
    ///
    /// `false` for callers that must describe every candidate rather than
    /// choose between them — the word list and the backlog histogram.
    pub require_due: bool,
}

impl<'a> SessionScoring<'a> {
    /// Production defaults: the shipped encounter model and depth weights, the
    /// swept horizon.
    pub fn new(values: &'a WordValue, tokens_per_day: f64) -> Self {
        Self {
            values,
            tokens_per_day,
            horizon_days: REVIEW_HORIZON_DAYS,
            model: EncounterModel::default(),
            weights: DepthWeights::default(),
            require_due: true,
        }
    }

    /// Rank every candidate, due or not. For the word list and the backlog
    /// histogram, which must cover the whole vocabulary rather than pick from
    /// it. Never for a session.
    pub fn including_not_due(mut self) -> Self {
        self.require_due = false;
        self
    }
}

/// Scores cards by **expected comprehension gained**, memoising the expensive
/// part.
///
/// The objective is `C(t) = Σ_w p_w · R_w(t)` — the chance a random token of
/// the learner's material is understood — so one review slot is worth that
/// sum's derivative:
///
/// ```text
/// gain_w = p_w · ( E[R_w(H) | reviewed now] − E[R_w(H) | not reviewed] )
/// ```
///
/// The value term and the retention term MULTIPLY because comprehension is a
/// probability-weighted sum; adding them would review a word you already know
/// perfectly for being frequent, and a worthless word for having a large gain.
///
/// Both branches carry the passive exposure the word gets anyway — the term a
/// conventional SRS has no need for, because in savi listening moves memory.
/// They differ only in whether a review happens now, so the comparison sits on
/// one window with one exposure model and is well-signed.
pub struct GainScorer {
    now_ms: i64,
    horizon_ms: i64,
    horizon_days: f64,
    tokens_per_day: f64,
    model: EncounterModel,
    /// Depth weights with the bare (unaided) terms scaled by
    /// `passive_efficacy`, used ONLY inside the counterfactual branches.
    passive_weights: DepthWeights,
}

impl GainScorer {
    pub fn new(now_ms: i64, scoring: &SessionScoring) -> Self {
        let eff = scoring.model.passive_efficacy;
        let w = scoring.weights;
        Self {
            now_ms,
            horizon_ms: (scoring.horizon_days * DAY_MS as f64) as i64,
            horizon_days: scoring.horizon_days,
            tokens_per_day: scoring.tokens_per_day,
            model: scoring.model,
            passive_weights: DepthWeights {
                bare_read: w.bare_read * eff,
                bare_heard: w.bare_heard * eff,
                bare_relisten: w.bare_relisten * eff,
                ..w
            },
        }
    }

    /// R at the horizon after exactly `k` passive occurrences, k = 0..=K_MAX.
    ///
    /// Occurrences land on a **fixed cadence** `H·i/(K_MAX+1)`, so entry `k` is
    /// entry `k−1` plus one more effect and the whole table costs `K_MAX`
    /// updates instead of `ΣK`. This is a deliberate change of model, made in
    /// SV-48 and worth stating plainly:
    ///
    /// The previous scheme placed `k` occurrences at `H·j/(k+1)`, j = 1..=k —
    /// the mean order statistics of `k` uniforms, i.e. the *correct* placement
    /// for a Poisson process conditioned on exactly `k` arrivals. It is the
    /// better model. It is also `O(k)` per entry and so `O(K²)` per table,
    /// which is what made a show simulation cost 4.3e9 FSRS updates and blew
    /// through Firebase's 60s proxy cap (SV-48). A deterministic cadence is
    /// the price paid for `O(K)`.
    ///
    /// What actually changes: the two schemes agree at `k = K_MAX` (both fill
    /// the horizon) and diverge most at small `k`, where an occurrence now
    /// arrives early in the horizon rather than in the middle of it. Gains
    /// shift accordingly, so sessions select differently than they did before
    /// SV-48. That was signed off as a modelling decision, not slipped in as
    /// an optimisation.
    ///
    /// Still deliberately NOT memoised on a quantised card key. An earlier
    /// draft did exactly that, sharing one table across cards of a similar
    /// shape — and it silently broke determinism, because the table a group
    /// shared was whichever card populated it first, i.e. `HashMap` iteration
    /// order. The session stopped being reproducible from
    /// `(deck, now_ms, seed)`, which is a property this module documents and
    /// the cloud relies on for its day-stable sessions.
    fn table(&self, state: &PairState) -> Vec<f64> {
        let at_h = self.now_ms + self.horizon_ms;
        let effect = ImplicitEffect::Reinforce {
            weight: self.passive_weights.bare_read,
            full_anchor_reset: false,
            difficulty_step: 0.0,
            scale_by_retrievability: true,
        };
        let mut out = Vec::with_capacity(PASSIVE_K_MAX + 1);
        out.push(retrievability(state, at_h));
        let mut s = *state;
        for k in 1..=PASSIVE_K_MAX {
            s.apply_effect(
                effect,
                self.now_ms
                    + self.horizon_ms * k as i64 / (PASSIVE_K_MAX as i64 + 1),
            );
            out.push(retrievability(&s, at_h));
        }
        out
    }

    /// Expected comprehension gained by reviewing this card now.
    pub fn gain(&self, state: &PairState, rate: f64) -> f64 {
        let lambda =
            self.model
                .lambda(rate, self.tokens_per_day, self.horizon_days);
        let mu = self.model.mean_scale * lambda;
        let mut post = *state;
        apply_expected_review(&mut post, self.now_ms);
        let reviewed = self.table(&post);
        let skipped = self.table(state);

        let (mut e_rev, mut e_skip, mut mass) = (0.0, 0.0, 0.0);
        for k in 0..=PASSIVE_K_MAX {
            let p = self.model.pmf(k, mu);
            e_rev += p * reviewed[k];
            e_skip += p * skipped[k];
            mass += p;
        }
        // Mass above K_MAX: both branches are saturated there, so assigning it
        // the last value is exact to the precision that matters and keeps the
        // two branches consistent with each other.
        let tail = (1.0 - mass).max(0.0);
        e_rev += tail * reviewed[PASSIVE_K_MAX];
        e_skip += tail * skipped[PASSIVE_K_MAX];

        (e_rev - e_skip) * rate
    }
}

/// One selected session card.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCard {
    pub lemma: String,
    pub direction: Direction,
    /// Legacy score, retained unchanged for wire compatibility. **No longer
    /// the ranking key** — see `comprehension_gain`.
    pub urgency: f64,
    /// Expected comprehension gained by reviewing this card now (SV-45). This
    /// is what the session is ordered by.
    pub comprehension_gain: f64,
    pub senses: Vec<SessionSense>,
    /// This card was drawn by the **exploration slice**, not by urgency.
    ///
    /// See [`EXPLORATION_SHARE`]. The flag exists so the rating can be
    /// identified later as part of an unbiased sample — every other rating in
    /// the log was chosen by the scheduler's own beliefs, which makes the log
    /// useless for checking whether those beliefs are right.
    pub exploration: bool,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSense {
    pub sense_key: String,
    /// The label to show — the stored one; empty for UNKNOWN_SENSE (the
    /// caller generates a fallback gloss and marks `generated`).
    pub gloss: String,
    /// Legacy score, retained for compatibility. Not the ranking key.
    pub urgency: f64,
    /// Expected comprehension gained by reviewing this sense now (SV-45).
    pub comprehension_gain: f64,
    pub retrievability: f64,
}

/// Deterministic xorshift64* — enough randomness for vicinity sampling
/// without pulling a rand dependency into savi-core.
/// Fraction of each session drawn uniformly at random instead of by urgency.
///
/// **Why a scheduler deliberately makes itself slightly worse.** Every rating
/// in the log was produced by a card the scheduler chose, using urgency
/// computed from the very memory state we want to check. That is a closed
/// loop: if the model wrongly believes a class of words is known, it stops
/// asking about them, so it never collects the evidence that would prove it
/// wrong — and every future fit inherits the blind spot. More data does not
/// dissolve this; sampling bias does not shrink with n, it just gets tighter
/// error bars.
///
/// The fix is the standard one from bandit problems: spend a small, fixed
/// share of each session on exploration. These cards are drawn uniformly from
/// the whole reviewable vocabulary — including words the model is confident
/// about, which urgency ranking would never surface — giving an unbiased
/// subsample to validate against.
///
/// 10% costs very little (two cards in a twenty-card session) and is the only
/// data in the log that can honestly answer "is the model right?".
pub const EXPLORATION_SHARE: f64 = 0.10;

/// Is this lemma in today's exploration slice?
///
/// A pure function of the session seed (which already encodes user ⊕ epoch-day)
/// and the lemma. Rotates daily: a word withheld from urgency ranking today is
/// ~90% likely to be an ordinary candidate tomorrow, so nothing is permanently
/// excluded from proper scheduling.
///
/// FNV-1a rather than `DefaultHasher`, whose output is explicitly not stable
/// across Rust releases — the partition would reshuffle under a compiler
/// upgrade, which would be a silent behaviour change even though it is no
/// longer a correctness one.
///
/// **This decides selection only, never analysis.** Which ratings came from the
/// slice is READ FROM [`Selection`] on the stored event, not recomputed here.
/// An earlier design did recompute it — that made `EXPLORATION_SHARE` and this
/// function un-changeable without re-labelling history, and misattributed any
/// rating whose session straddled UTC midnight (assembled under one day's seed,
/// timestamped under the next). Recording the fact removed both problems.
pub fn is_exploration_pick(seed: u64, lemma: &str, share: f64) -> bool {
    let mut h = seed ^ 0xcbf2_9ce4_8422_2325;
    for b in lemma.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    (h % 10_000) < (share.clamp(0.0, 1.0) * 10_000.0) as u64
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0.max(1);
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
}

/// Assemble a review session for one direction.
///
/// - Word urgency = max over its presentable senses' pair urgencies.
/// - Backlog = words whose weakest sense is below [`DESIRED_RETENTION`].
/// - `t_alt` = now + backlog/(throughput·2) days.
/// - Selection: top-`size` by urgency, but words within the *vicinity band*
///   of the cut (±5% of the boundary urgency) are shuffled with `seed` so
///   near-ties rotate between sessions instead of starving.
/// - `exclude_lemma` hooks language-specific filters (ES proper-noun
///   capitalization heuristic; grammar words never enter — the lemmatizer
///   already dropped them).
pub fn assemble_session(
    deck: &Deck,
    direction: Direction,
    size: usize,
    now_ms: i64,
    throughput_per_day: f64,
    seed: u64,
    // `exploration_share`: fraction of the session drawn uniformly instead of
    // by urgency. Pass EXPLORATION_SHARE in production; 0.0 disables it, for
    // tests that assert on pure urgency ranking and for the SV-30 simulation,
    // which models a scheduler rather than instrumenting one.
    exploration_share: f64,
    // SV-45: what a word is worth to this learner, and how much passive
    // exposure it gets anyway. The ranking key comes from here; `urgency` is
    // still computed and reported, but no longer decides anything.
    scoring: &SessionScoring,
    exclude_lemma: impl Fn(&str) -> bool,
) -> Vec<SessionCard> {
    let scorer = GainScorer::new(now_ms, scoring);
    let mut backlog = 0usize;
    let mut candidates: Vec<SessionCard> = Vec::new();

    // First pass: backlog size (needed for t_alt before urgency ranking).
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != direction || exclude_lemma(lemma) {
            continue;
        }
        let senses = cards.presentable_senses(SENSE_CAP);
        if senses.is_empty() {
            continue;
        }
        if senses
            .iter()
            .any(|(_, s)| retrievability(s, now_ms) < DESIRED_RETENTION)
        {
            backlog += 1;
        }
    }

    let wait_days = backlog as f64 / (throughput_per_day.max(0.1) * 2.0);
    let t_alt_ms = now_ms + (wait_days * DAY_MS as f64) as i64;

    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != direction || exclude_lemma(lemma) {
            continue;
        }
        let senses = cards.presentable_senses(SENSE_CAP);
        if senses.is_empty() {
            continue;
        }
        let rate = scoring.values.rate(lemma);
        let sense_cards: Vec<SessionSense> = senses
            .iter()
            .map(|(key, state)| SessionSense {
                sense_key: key.to_string(),
                gloss: cards.labels.get(*key).cloned().unwrap_or_default(),
                urgency: urgency(state, now_ms, t_alt_ms),
                comprehension_gain: scorer.gain(state, rate),
                retrievability: retrievability(state, now_ms),
            })
            .collect();
        let word_urgency = sense_cards
            .iter()
            .map(|s| s.urgency)
            .fold(f64::NEG_INFINITY, f64::max);
        let word_gain = sense_cards
            .iter()
            .map(|s| s.comprehension_gain)
            .fold(f64::NEG_INFINITY, f64::max);
        candidates.push(SessionCard {
            lemma: lemma.clone(),
            direction,
            urgency: word_urgency,
            comprehension_gain: word_gain,
            senses: sense_cards,
            exploration: is_exploration_pick(seed, lemma, exploration_share),
        });
    }

    // Split off the exploration slice BEFORE ranking.
    //
    // Eligible lemmas are withheld from urgency selection entirely, which is
    // what makes membership decidable after the fact: a rating of an eligible
    // lemma on that day can only have come from the exploration quota, so the
    // analysis side needs nothing recorded beyond (user, day, lemma).
    let quota = ((size as f64) * exploration_share).round() as usize;
    let mut explore: Vec<SessionCard> = Vec::new();
    if quota > 0 {
        let (mut eligible, rest): (Vec<SessionCard>, Vec<SessionCard>) =
            candidates.into_iter().partition(|c| c.exploration);
        candidates = rest;
        // Uniform draw over the WHOLE reviewable vocabulary — deliberately
        // including words the model is confident about. Those are precisely
        // the ones urgency would never surface, and precisely the ones whose
        // outcomes tell us whether that confidence is earned.
        eligible.sort_by(|a, b| a.lemma.cmp(&b.lemma));
        let mut rng = Rng(seed ^ 0x5DEE_CE66_D9E4_1F03);
        for i in (1..eligible.len()).rev() {
            let j = (rng.next() % (i as u64 + 1)) as usize;
            eligible.swap(i, j);
        }
        eligible.truncate(quota);
        explore = eligible;
    } else {
        for c in candidates.iter_mut() {
            c.exploration = false;
        }
    }
    // Anki's due gate, applied to the ranked half ONLY — the exploration slice
    // was partitioned off above and keeps its full pool by design.
    //
    // A word is due when any presentable sense has decayed past
    // `DESIRED_RETENTION`; a word every sense of which is still above it is not
    // at risk, and showing it spends a slot to gain almost nothing.
    if scoring.require_due {
        candidates.retain(|c| {
            c.senses
                .iter()
                .any(|s| s.retrievability < DESIRED_RETENTION)
        });
    }

    // The urgency half fills what the exploration slice did not claim.
    let size = size.saturating_sub(explore.len());

    // Deterministic base order, then vicinity shuffle around the cut.
    candidates.sort_by(|a, b| {
        b.comprehension_gain
            .partial_cmp(&a.comprehension_gain)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.lemma.cmp(&b.lemma))
    });
    if candidates.len() > size && size > 0 {
        let boundary = candidates[size - 1].comprehension_gain;
        let band = boundary.abs() * 0.05;
        let lo_limit = boundary - band;
        let hi_limit = boundary + band;
        let band_start = candidates
            .iter()
            .position(|c| c.comprehension_gain <= hi_limit)
            .unwrap_or(0);
        let band_end = candidates
            .iter()
            .position(|c| c.comprehension_gain < lo_limit)
            .unwrap_or(candidates.len());
        if band_end > band_start + 1 {
            let mut rng = Rng(seed ^ 0x9E37_79B9_7F4A_7C15);
            let slice = &mut candidates[band_start..band_end];
            for i in (1..slice.len()).rev() {
                let j = (rng.next() % (i as u64 + 1)) as usize;
                slice.swap(i, j);
            }
        }
    }
    candidates.truncate(size);
    // Exploration cards ride at the end of the ranking rather than being
    // interleaved: the caller presents in order, and a low-urgency word
    // appearing mid-session would otherwise look like a ranking bug.
    candidates.extend(explore);
    candidates
}

/// Per-lemma proficiency in [0, 1]: exposure-weighted mean of the
/// comprehension pairs' retrievabilities. This is the number the glossing
/// decision consumes (gloss when below the user's threshold).
pub fn proficiency_map(deck: &Deck, now_ms: i64) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != Direction::Comprehension {
            continue;
        }
        let mut num = 0.0f64;
        let mut den = 0.0f64;
        for (key, state) in cards.senses.iter() {
            let w = (cards.exposure.get(key).copied().unwrap_or(0) + 1) as f64;
            num += w * retrievability(state, now_ms);
            den += w;
        }
        if den > 0.0 {
            out.insert(lemma.clone(), num / den);
        }
    }
    out
}

/// Lemmas of `direction` that are **mature** — every presentable sense with a
/// stability of at least [`MATURE_STABILITY_DAYS`].
///
/// This is Anki's maturity line, not a savi invention. Anki calls a card mature
/// at `interval >= 21 days`; under FSRS-4.5 at 0.9 desired retention the
/// interval IS the stability (that is what stability means — see
/// [`due_at_ms`]), so "stability ≥ 21d" and Anki's rule are the same predicate.
/// It also makes savi's two roads into Known agree: an imported Anki card
/// counts as known at `MATURE_INTERVAL_DAYS`, and now so does a word earned
/// here.
///
/// **Why not retrievability ≥ 0.9** (the first implementation): that is a
/// *momentary* property — true immediately after any review or even a single
/// passive exposure, then false again a day later. It answers "would you recall
/// this right now", which is the backlog's question, not "have you learned
/// this". Using it made a word met once five minutes ago read as Known.
/// Stability answers the durable question: this memory holds for three weeks.
/// It rises only through real reinforcement and never decays with mere time.
///
/// The backlog deliberately keeps the retrievability rule — *due* and *known*
/// are different questions, and a word with 2-day stability reviewed an hour
/// ago is neither due nor known.
///
/// Weakest-sense, not a mean: [`proficiency_map`] is exposure-weighted, so a
/// word with one strong and one weak sense averages above any bar while half
/// of it is unlearned. A mean is right for the glossing decision (how well do
/// you know this word, roughly?); Known has to be a floor.
pub fn known_lemmas(
    deck: &Deck,
    direction: Direction,
) -> std::collections::HashSet<String> {
    let mut out = std::collections::HashSet::new();
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir == direction && is_mature(cards) {
            out.insert(lemma.clone());
        }
    }
    out
}

/// One lemma's bucket AND when it last entered that bucket.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BucketStanding {
    pub bucket: crate::vocab::Bucket,
    /// The instant the lemma last entered `bucket` — `None` only when the
    /// projection was restored from rows written before entry tracking
    /// existed. Readers treat `None` as "entered long ago": a gain figure must
    /// never invent progress it cannot evidence.
    pub entered_at_ms: Option<i64>,
}

impl BucketStanding {
    /// Did this lemma enter its current bucket at or after `from_ms`?
    ///
    /// The whole gains row, in one comparison. Note it asks about ENTRY, not
    /// membership: a word that settled into the word box 200 days ago is still
    /// there, and reporting it as this week's progress — which a membership
    /// count does — congratulates the user for standing still.
    pub fn entered_since(&self, from_ms: i64) -> bool {
        self.entered_at_ms.is_some_and(|at| at >= from_ms)
    }
}

/// Every tracked lemma's bucket and entry instant, by the FULL rule: explicit
/// vocab evidence ∪ FSRS maturity.
///
/// This is the one place the two roads into "Known" are joined, so the
/// coverage chart, the summary counts and the gains row all read the same
/// answer — they used to run the join separately, and the gains row ran it
/// four more times over prefixes of the log.
///
/// ## Combining two step functions
///
/// The vocab half knows when *its* answer last changed
/// ([`crate::vocab::LemmaAgg::bucket_since_ms`]); the deck half knows when
/// maturity last flipped ([`Deck::maturity_changed_at`]). The final bucket is
/// a function of both, so its entry instant is derived:
///
/// - **Mature now** → Known. If the vocab half also says Known, the run began
///   at the earlier of the two; otherwise maturity alone carries it, and the
///   run began exactly when maturity did.
/// - **Not mature** → the vocab bucket, entered at the LATER of "the vocab
///   answer settled" and "maturity ended" — a word that dropped out of Known
///   yesterday entered the word box yesterday, not whenever it was last met.
///
/// The residual approximation: a lemma whose two halves alternated with an
/// overlap (vocab Known, then maturity taking over before the vocab evidence
/// lapsed) reports the later of the surviving edges rather than the true start
/// of the combined run. Reconstructing that needs each half's full history,
/// not its last edge. It requires a demotion — the user graduating a word they
/// had marked known, or a lapse dropping a mature sense — so it cannot happen
/// to a word that has only ever moved forwards.
pub fn bucket_standings(
    deck: &Deck,
    aggs: &HashMap<String, crate::vocab::LemmaAgg>,
) -> HashMap<String, BucketStanding> {
    use crate::vocab::Bucket;

    let mut out: HashMap<String, BucketStanding> =
        HashMap::with_capacity(aggs.len());
    for (lemma, agg) in aggs {
        let Some(bucket) = agg.bucket() else { continue };
        if agg.knowledge_bucket.is_some() {
            // Imported coverage has no inferred date; genuine action dates
            // survive. Explicit Learn also beats an old mature card.
            out.insert(
                lemma.clone(),
                BucketStanding {
                    bucket,
                    entered_at_ms: agg.bucket_since_ms,
                },
            );
            continue;
        }
        out.insert(
            lemma.clone(),
            standing(
                bucket,
                agg.bucket_since_ms,
                deck.maturity_changed_at(lemma),
            ),
        );
    }
    // A lemma can be mature with no vocab evidence at all — reviewed into
    // maturity having never been marked or flagged. `aggs` would not list it,
    // and the chart would lose a word the user demonstrably knows.
    for lemma in deck.mature_since.keys() {
        out.entry(lemma.clone()).or_insert(BucketStanding {
            bucket: Bucket::Known,
            entered_at_ms: deck.mature_since.get(lemma).copied(),
        });
    }
    out
}

/// The combination rule, split out so it is testable on its inputs alone.
fn standing(
    vocab_bucket: crate::vocab::Bucket,
    vocab_since_ms: Option<i64>,
    maturity: Option<(bool, i64)>,
) -> BucketStanding {
    use crate::vocab::Bucket;
    match maturity {
        // Mature now: Known, whatever the vocab half says.
        Some((true, mature_at)) if vocab_bucket == Bucket::Known => {
            BucketStanding {
                bucket: Bucket::Known,
                // Both roads lead here; the run began at whichever arrived
                // first.
                entered_at_ms: Some(
                    vocab_since_ms.map_or(mature_at, |v| v.min(mature_at)),
                ),
            }
        }
        Some((true, mature_at)) => BucketStanding {
            bucket: Bucket::Known,
            entered_at_ms: Some(mature_at),
        },
        // Was mature, no longer: the vocab bucket resumed at the later edge.
        Some((false, ended_at)) => BucketStanding {
            bucket: vocab_bucket,
            entered_at_ms: Some(
                vocab_since_ms.map_or(ended_at, |v| v.max(ended_at)),
            ),
        },
        // Never mature: the vocab half is the whole story.
        None => BucketStanding {
            bucket: vocab_bucket,
            entered_at_ms: vocab_since_ms,
        },
    }
}

/// Anki's maturity line for one lemma's cards: every presentable sense at a
/// stability of at least [`MATURE_STABILITY_DAYS`].
///
/// Extracted so [`known_lemmas`] and the fold's transition tracking apply
/// literally the same rule — two copies of this would let the "known" chart
/// and the "words gained" row disagree about the same word, which is exactly
/// the class of bug the shared projection exists to prevent.
///
/// Note what it does NOT depend on: `now`. Stability is a property of the
/// memory model that moves only when an event arrives, unlike retrievability,
/// which decays continuously. That is what makes maturity a step function with
/// edges at events — and therefore something the fold can timestamp at all.
pub fn is_mature(cards: &LemmaCards) -> bool {
    let senses = cards.presentable_senses(SENSE_CAP);
    !senses.is_empty()
        && senses
            .iter()
            .all(|(_, s)| s.stability >= MATURE_STABILITY_DAYS)
}

/// The instant a state's retrievability decays to [`DESIRED_RETENTION`] — the
/// moment the card joins the backlog, and the "due" a word list shows.
///
/// Inverts the forgetting curve: R(t) = (1 + FACTOR·t/S)^DECAY = 0.9 solves to
/// t = S·(0.9^(1/DECAY) − 1)/FACTOR days. With FSRS-4.5's constants that
/// simplifies to exactly `t = S` — stability IS the 90%-retention interval —
/// but it is written out rather than hardcoded so retuning DECAY/FACTOR can't
/// silently leave this behind.
pub fn due_at_ms(state: &PairState) -> i64 {
    let t_days = state.stability.max(0.1)
        * (DESIRED_RETENTION.powf(1.0 / DECAY) - 1.0)
        / FACTOR;
    state.anchor_ms + (t_days * DAY_MS as f64) as i64
}

/// One word's review standing, independent of session selection.
///
/// The three FSRS quantities all describe the **governing sense** — the one
/// with the lowest stability, which is the sense that decides whether the word
/// counts as known ([`known_lemmas`]) and the one holding it back. Reporting
/// each from a different sense (weakest stability, weakest retrievability,
/// hardest difficulty) would produce a row describing no card that exists.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordStanding {
    /// Legacy score, retained for compatibility. Not the ranking key.
    pub urgency: f64,
    /// Expected comprehension gained by reviewing this word now (SV-45) —
    /// what both the session and the word list rank on.
    pub comprehension_gain: f64,
    /// Governing sense's stability in days — how long the memory holds. This
    /// is the quantity [`MATURE_STABILITY_DAYS`] is compared against.
    pub stability: f64,
    /// Governing sense's difficulty, 1 (easy) – 10 (hard). Intrinsic to the
    /// item and your history with it; it does not decay.
    pub difficulty: f64,
    /// Governing sense's retrievability — probability of recall right now.
    pub retrievability: f64,
    /// EARLIEST instant any sense hits [`DESIRED_RETENTION`] — "when does this
    /// word next need attention", so it takes the min across senses rather
    /// than following the governing sense. Already past for a word in the
    /// backlog.
    pub due_at_ms: i64,
}

/// Every reviewable word's urgency and due instant, unranked and unshuffled.
///
/// What a word list needs and [`assemble_session`] deliberately won't give:
/// that returns only the chosen top-N, with near-ties shuffled so they rotate
/// between sessions. This runs the SAME urgency math over every candidate — by
/// calling `assemble_session` with an unbounded size, the door
/// [`urgency_histogram`] already uses — so a list and a session can never
/// disagree about which word is more urgent.
pub fn word_standings(
    deck: &Deck,
    direction: Direction,
    now_ms: i64,
    throughput_per_day: f64,
    scoring: &SessionScoring,
    exclude_lemma: impl Fn(&str) -> bool,
) -> HashMap<String, WordStanding> {
    let all = assemble_session(
        deck,
        direction,
        usize::MAX,
        now_ms,
        throughput_per_day,
        0,
        0.0,
        scoring,
        exclude_lemma,
    );
    let mut out: HashMap<String, WordStanding> = all
        .into_iter()
        .map(|card| {
            // Urgency is the only field `SessionCard` carries that the deck
            // cannot cheaply re-derive; the FSRS trio comes from the pass
            // below, which has the `PairState`s themselves.
            (
                card.lemma,
                WordStanding {
                    urgency: card.urgency,
                    comprehension_gain: card.comprehension_gain,
                    stability: 0.0,
                    difficulty: 0.0,
                    retrievability: 0.0,
                    due_at_ms: 0,
                },
            )
        })
        .collect();

    // Second pass over the deck: `SessionSense` exposes retrievability but not
    // the stability and difficulty behind it. Only lemmas already in `out` are
    // touched, so the exclusion filter above still governs membership.
    for ((lemma, dir), cards) in deck.cards.iter() {
        if *dir != direction {
            continue;
        }
        let Some(standing) = out.get_mut(lemma) else {
            continue;
        };
        let senses = cards.presentable_senses(SENSE_CAP);
        // The governing sense: lowest stability. It decides `known_lemmas`, so
        // reporting the trio from it keeps the list's numbers and the list's
        // bucket telling one story.
        let Some((_, weakest)) = senses.iter().min_by(|a, b| {
            a.1.stability
                .partial_cmp(&b.1.stability)
                .unwrap_or(std::cmp::Ordering::Equal)
        }) else {
            continue;
        };
        standing.stability = weakest.stability;
        standing.difficulty = weakest.difficulty;
        standing.retrievability = retrievability(weakest, now_ms);
        // Due is the EARLIEST across senses — "when does this word next need
        // attention" — which need not be the governing sense's, since senses
        // decay from different anchors.
        if let Some(due) =
            senses.iter().map(|(_, state)| due_at_ms(state)).min()
        {
            standing.due_at_ms = due;
        }
    }
    out
}

/// Urgency histogram over words of one direction — the SV-22 Review-page
/// distribution graph's raw bins.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UrgencyBin {
    /// Bin edges on a FIXED [0, 1] axis of **recall deficit**
    /// (`1 - retrievability` of the word's weakest sense): 0 = just reviewed,
    /// 1 = fully forgotten. Not raw urgency — see `urgency_histogram`.
    pub bin_min: f64,
    pub bin_max: f64,
    pub count: u64,
}

pub fn urgency_histogram(
    deck: &Deck,
    direction: Direction,
    now_ms: i64,
    throughput_per_day: f64,
    bins: usize,
    scoring: &SessionScoring,
    exclude_lemma: impl Fn(&str) -> bool,
) -> (usize, Vec<UrgencyBin>) {
    let all = assemble_session(
        deck,
        direction,
        usize::MAX,
        now_ms,
        throughput_per_day,
        0,
        // The histogram describes the whole backlog, not a sitting: an
        // exploration slice would silently drop 10% of the deck from it.
        0.0,
        scoring,
        exclude_lemma,
    );
    let backlog = all
        .iter()
        .filter(|c| {
            c.senses
                .iter()
                .any(|s| s.retrievability < DESIRED_RETENTION)
        })
        .count();
    if bins == 0 {
        return (backlog, Vec::new());
    }

    // Bins are FIXED over [0, 1] and always all emitted, including empty ones.
    //
    // They used to span the observed `[min, max]` of raw urgency, which made
    // the axis rescale on every load: the curve always filled the width, so
    // reviewing could never be seen to move it. A person reviewing words wants
    // to watch the mass slide left, and a self-normalizing axis can't show
    // that — it is the one thing it structurally cannot show.
    //
    // The x quantity is therefore RECALL DEFICIT, `1 - retrievability` of the
    // weakest sense, not raw urgency. Urgency is a difference of expected
    // stabilities measured in DAYS: unbounded above, and scaling with how
    // mature a card is, so a single overdue mature word would squash every
    // other word into the first bin of any fixed scale. Deficit is bounded by
    // construction, needs no arbitrary ceiling, and moves the right way — a
    // reviewed word jumps to retrievability ~1, i.e. deficit ~0, i.e. hard
    // left.
    //
    // It also agrees with the backlog rule directly above: a word is in the
    // backlog exactly when some sense sits below DESIRED_RETENTION, which is
    // deficit > 0.1 — the right nine tenths of the axis.
    let mut counts = vec![0u64; bins];
    for c in &all {
        let weakest = c
            .senses
            .iter()
            .map(|s| s.retrievability)
            .fold(f64::INFINITY, f64::min);
        if !weakest.is_finite() {
            continue;
        }
        let deficit = (1.0 - weakest).clamp(0.0, 1.0);
        // `min` keeps deficit == 1.0 inside the last bin rather than off the
        // end.
        let idx = ((deficit * bins as f64) as usize).min(bins - 1);
        counts[idx] += 1;
    }

    let width = 1.0 / bins as f64;
    let out = counts
        .into_iter()
        .enumerate()
        .map(|(i, count)| UrgencyBin {
            bin_min: i as f64 * width,
            bin_max: (i + 1) as f64 * width,
            count,
        })
        .collect();
    (backlog, out)
}

/// ES proper-noun heuristic: predominantly uppercase-initial surfaces
/// mid-corpus ⇒ likely a name (the analyzer can't tag it). JA is unaffected
/// (no case). Applied by the cloud at assembly time.
pub fn is_probable_proper_noun(deck: &Deck, lemma: &str) -> bool {
    match deck.surface_case.get(lemma) {
        Some((upper, total)) if *total > 0 => {
            (*upper as f64 / *total as f64) > 0.8
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {

    // --- SV-45 test seam -------------------------------------------------
    //
    // Selection now ranks on expected comprehension gain, which needs a word
    // value signal. These wrappers derive one from the deck itself so the
    // existing tests keep reading as they did, and so every test exercises the
    // REAL ranking path rather than a bypass.

    fn values_for(deck: &Deck) -> crate::wordvalue::WordValue {
        let counts = deck
            .cards
            .iter()
            .filter(|((_, d), _)| *d == Direction::Comprehension)
            .map(|((l, _), c)| {
                (l.clone(), c.exposure.values().sum::<u64>().max(1))
            })
            .collect();
        crate::wordvalue::WordValue::from_counts(
            "es",
            counts,
            crate::wordvalue::DEFAULT_PRIOR_STRENGTH,
        )
    }

    /// SV-48: `table` must build entry `k` from entry `k−1` with ONE more
    /// effect, at the fixed cadence `H·k/(K_MAX+1)`. The scheme this replaced
    /// re-spread `k` occurrences at `H·j/(k+1)` for every `k` — `O(K²)`, which
    /// cost a show simulation 9× its runtime and pushed it past Firebase's 60s
    /// proxy cap. Pin the placement here so a revert fails in this test rather
    /// than as a 502 in the founder's browser.
    #[test]
    fn passive_occurrences_land_on_a_fixed_cadence() {
        let values = crate::wordvalue::WordValue::from_counts(
            "es",
            Default::default(),
            crate::wordvalue::DEFAULT_PRIOR_STRENGTH,
        );
        let scoring = SessionScoring::new(&values, 1_000.0);
        let now = 1_700_000_000_000i64;
        let scorer = GainScorer::new(now, &scoring);
        // Keep both powf calls at runtime. On Windows GNU, folding the
        // reference value at compile time changes the last bit at k = 0.
        let state = PairState {
            stability: std::hint::black_box(5.0),
            difficulty: 5.0,
            anchor_ms: now - 3 * DAY_MS,
            reviews: 2,
        };

        let got = scorer.table(&state);
        assert_eq!(got.len(), PASSIVE_K_MAX + 1);

        // Rebuild independently at the fixed cadence.
        let horizon_ms = (scoring.horizon_days * DAY_MS as f64) as i64;
        let at_h = now + horizon_ms;
        let effect = ImplicitEffect::Reinforce {
            weight: scorer.passive_weights.bare_read,
            full_anchor_reset: false,
            difficulty_step: 0.0,
            scale_by_retrievability: true,
        };
        let mut s = state;
        let mut want = vec![retrievability(&state, at_h)];
        for k in 1..=PASSIVE_K_MAX {
            s.apply_effect(
                effect,
                now + horizon_ms * k as i64 / (PASSIVE_K_MAX as i64 + 1),
            );
            want.push(retrievability(&s, at_h));
        }
        assert_eq!(
            got, want,
            "each entry must extend the previous by one occurrence"
        );

        // The property that distinguishes the two schemes: entry 1's
        // occurrence sits EARLY in the horizon, not at its midpoint, so it has
        // longer to decay before the horizon than the old placement did.
        let mut mid = state;
        mid.apply_effect(effect, now + horizon_ms / 2);
        assert!(
            got[1] < retrievability(&mid, at_h),
            "k=1 must sit at H/{}, not the old H/2 midpoint",
            PASSIVE_K_MAX + 1
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn session(
        deck: &Deck,
        direction: Direction,
        size: usize,
        now_ms: i64,
        throughput: f64,
        seed: u64,
        exploration_share: f64,
        exclude: impl Fn(&str) -> bool,
    ) -> Vec<SessionCard> {
        let values = values_for(deck);
        assemble_session(
            deck,
            direction,
            size,
            now_ms,
            throughput,
            seed,
            exploration_share,
            &SessionScoring::new(&values, 200.0),
            exclude,
        )
    }

    fn standings(
        deck: &Deck,
        direction: Direction,
        now_ms: i64,
        throughput: f64,
        exclude: impl Fn(&str) -> bool,
    ) -> HashMap<String, WordStanding> {
        let values = values_for(deck);
        // Describes every candidate, so no due gate — same as the word list.
        word_standings(
            deck,
            direction,
            now_ms,
            throughput,
            &SessionScoring::new(&values, 200.0).including_not_due(),
            exclude,
        )
    }

    fn histogram(
        deck: &Deck,
        direction: Direction,
        now_ms: i64,
        throughput: f64,
        bins: usize,
        exclude: impl Fn(&str) -> bool,
    ) -> (usize, Vec<UrgencyBin>) {
        let values = values_for(deck);
        // Describes the whole backlog, so no due gate — same as the overview.
        urgency_histogram(
            deck,
            direction,
            now_ms,
            throughput,
            bins,
            &SessionScoring::new(&values, 200.0).including_not_due(),
            exclude,
        )
    }

    use super::*;
    use crate::encounter::TokenEncounter;

    /// Tests write times as small offsets ("day 5"), but `Deck::fold` now
    /// discards instants before 2020 as corrupt — so the helpers rebase onto a
    /// plausible epoch. Relative arithmetic is unchanged; only the origin
    /// moves. `EPOCH` is exported for the handful of tests that compute an
    /// expected `now` themselves.
    const EPOCH: i64 = EARLIEST_PLAUSIBLE_MS;

    fn enc(
        surface: &str,
        ctx: EncounterContext,
        gloss: Option<&str>,
        at: i64,
    ) -> TokenEncounter {
        let mut e = TokenEncounter::new("es", surface, None);
        e.encounter_context = ctx;
        e.gloss = gloss.map(|g| g.to_string());
        e.occurred_at_ms = EPOCH + at;
        e
    }

    fn rev(
        lemma: &str,
        gloss: &str,
        dir: Direction,
        rating: u8,
        at: i64,
    ) -> ReviewEvent {
        let mut r = ReviewEvent::new("es", lemma, gloss, dir, rating);
        r.occurred_at_ms = EPOCH + at;
        r
    }

    fn identity(e: &TokenEncounter) -> Option<String> {
        Some(e.surface.to_lowercase())
    }

    /// The ANCHORED weights, not a hand-written copy of them.
    ///
    /// This was once a literal duplicate of the defaults, and it drifted the
    /// moment they changed — every test kept asserting against `bare: 0.05`
    /// while the product shipped `0.20`, so the change under test was
    /// invisible to the suite. Deriving it removes the failure mode.
    ///
    /// ANCHORED rather than `default()` since SV-23: `default()` now reads
    /// `data/depth_weights.json`, which a training run may rewrite. These
    /// tests assert scheduler *behaviour* (bare beats glossed above the
    /// crossover, maturity pace, the issue's urgency example), and that
    /// behaviour is a property of the hand-set vector. Pinning them to
    /// ANCHORED means adopting a fit can never silently invalidate the
    /// reasoning they encode — a fit that breaks them should be read in the
    /// trainer's report, not as a red suite.
    fn w() -> DepthWeights {
        DepthWeights::ANCHORED
    }

    // ---- FSRS base math -------------------------------------------------

    #[test]
    fn initial_states_match_weights() {
        for g in 1..=4u8 {
            assert_eq!(initial_stability(g), FSRS_WEIGHTS[(g - 1) as usize]);
        }
        // D0 is linear in the grade, harder for Again than Easy.
        assert!(initial_difficulty(1) > initial_difficulty(3));
        assert!(initial_difficulty(3) > initial_difficulty(4));
        assert!((initial_difficulty(3) - FSRS_WEIGHTS[4]).abs() < 1e-9);
    }

    #[test]
    fn retrievability_is_090_at_stability_days() {
        let s = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let r = retrievability(&s, 10 * DAY_MS);
        assert!((r - 0.9).abs() < 1e-6, "R(S) should be 0.9, got {r}");
        assert!(retrievability(&s, 0) > 0.999);
        assert!(retrievability(&s, 100 * DAY_MS) < 0.7);
    }

    #[test]
    fn success_grows_stability_lapse_shrinks_it() {
        let mut good = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        good.apply_review(3, 10 * DAY_MS);
        assert!(good.stability > 10.0);

        let mut again = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        again.apply_review(1, 10 * DAY_MS);
        assert!(again.stability < 10.0);
        assert!(again.difficulty > 5.0, "Again raises difficulty");

        let mut hard = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        hard.apply_review(2, 10 * DAY_MS);
        let mut easy = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        easy.apply_review(4, 10 * DAY_MS);
        assert!(hard.stability < good.stability);
        assert!(good.stability < easy.stability);
    }

    #[test]
    fn spacing_effect_is_built_in() {
        // Reviewing when R ≈ 1 (just seen) gains almost nothing; reviewing
        // when R is low gains a lot.
        let s = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let sinc_fresh =
            stability_increase(10.0, 5.0, retrievability(&s, 3_600_000), 3);
        let sinc_late =
            stability_increase(10.0, 5.0, retrievability(&s, 30 * DAY_MS), 3);
        assert!(sinc_fresh < 1.05, "fresh SInc ~1, got {sinc_fresh}");
        assert!(
            sinc_late > sinc_fresh + 0.5,
            "late review must gain much more"
        );
    }

    // ---- implicit (confidence-weighted) updates -------------------------

    #[test]
    fn implicit_weight_interpolates_between_noop_and_full_good() {
        let base = PairState {
            stability: 5.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let at = 10 * DAY_MS;

        let mut zero = base;
        zero.apply_implicit(0.0, true, 0.0, at, false);
        assert!((zero.stability - 5.0).abs() < 1e-9);

        // w = 1.0 equals a full Good stability gain AT THE CURRENT
        // DIFFICULTY (implicit events never move D; a graded review updates
        // D first, so it differs slightly by construction).
        let mut full = base;
        full.apply_implicit(1.0, true, 0.0, at, false);
        let r = retrievability(&base, at);
        let expected = base.stability
            * stability_increase(base.stability, base.difficulty, r, 3);
        assert!((full.stability - expected).abs() < 1e-9);
        assert_eq!(full.difficulty, base.difficulty);

        let mut frac = base;
        frac.apply_implicit(0.10, true, 0.0, at, false);
        assert!(frac.stability > 5.0 && frac.stability < full.stability);
    }

    #[test]
    fn a_media_time_masquerading_as_a_timestamp_cannot_mark_a_word_known() {
        // The real incident, reproduced from the founder's data. The re-listen
        // player sent a line's MEDIA time (1711 ms = 1.7 s into the episode)
        // where wall-clock was expected, so 81 encounters landed in 1970. FSRS
        // then saw ~20,000 days to the next real encounter, drove R to zero,
        // and applied a colossal stability increase — `usar`, met a handful of
        // times, came out "holds 13 months" and permanently Known.
        let real = EPOCH + 400 * DAY_MS;
        let mut poison = TokenEncounter::new("es", "usar", None);
        poison.encounter_context = EncounterContext::Bare;
        poison.occurred_at_ms = 1711; // 1.7 s after the epoch

        let mut normal: Vec<TokenEncounter> = (0..7)
            .map(|i| {
                enc(
                    "usar",
                    EncounterContext::Bare,
                    None,
                    400 * DAY_MS + i * DAY_MS / 4,
                )
            })
            .collect();
        let clean = Deck::fold("es", &normal, &[], w(), identity);
        normal.insert(0, poison);
        let poisoned = Deck::fold("es", &normal, &[], w(), identity);

        let stability = |d: &Deck| {
            d.cards[&("usar".to_string(), Direction::Comprehension)]
                .senses
                .values()
                .next()
                .expect("a sense")
                .stability
        };
        // Identical: the corrupt row is discarded, not merely diluted.
        assert!(
            (stability(&poisoned) - stability(&clean)).abs() < 1e-9,
            "poisoned {} should equal clean {}",
            stability(&poisoned),
            stability(&clean),
        );
        // And seven passive encounters do not make a word Known.
        let _ = real;
        assert!(
            !known_lemmas(&poisoned, Direction::Comprehension).contains("usar"),
            "seven glances is not 21 days of stability",
        );
    }

    #[test]
    fn plausible_instant_rejects_the_epoch_and_accepts_the_present() {
        assert!(!plausible_instant(0));
        assert!(!plausible_instant(1711)); // the founder's actual value
        assert!(!plausible_instant(34_791));
        assert!(plausible_instant(EARLIEST_PLAUSIBLE_MS));
        assert!(plausible_instant(1_785_050_000_000)); // mid-2026
    }

    #[test]
    fn an_unaided_read_of_a_known_word_beats_being_told() {
        // The founder's argument, made concrete: a bare word demands the
        // retrieval that a glossed one hands you, so where the retrieval
        // probably SUCCEEDED it must be worth more. Under the old flat 0.05 it
        // was worth half as much, which had retrieval-vs-restudy backwards.
        let base = PairState {
            stability: 5.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let at = DAY_MS / 2; // r ≈ 0.99 — you almost certainly knew it
        assert!(retrievability(&base, at) > 0.95);

        let mut bare = base;
        bare.apply_implicit(w().bare_read, false, 0.0, at, true);
        let mut glossed = base;
        glossed.apply_implicit(w().glossed, true, 0.0, at, false);

        assert!(
            bare.stability - 5.0 > (glossed.stability - 5.0) * 1.5,
            "bare {} should clearly beat glossed {} at high r",
            bare.stability,
            glossed.stability,
        );
    }

    #[test]
    fn being_told_beats_a_read_you_probably_failed() {
        // The other side of the same rule, and why this is a SCALE rather than
        // a swap: if the word was likely gone, seeing the meaning is real
        // restudy while an unobserved retrieval probably never happened.
        let base = PairState {
            stability: 5.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let at = 200 * DAY_MS; // r ≈ 0.31
        assert!(retrievability(&base, at) < 0.4);

        let mut bare = base;
        bare.apply_implicit(w().bare_read, false, 0.0, at, true);
        let mut glossed = base;
        glossed.apply_implicit(w().glossed, true, 0.0, at, false);

        assert!(
            bare.stability < glossed.stability,
            "at low r, glossed {} should beat bare {}",
            glossed.stability,
            bare.stability,
        );
    }

    #[test]
    fn bare_credit_is_proportional_to_retrievability() {
        // The mechanism itself, isolated from the forgetting curve: same state,
        // same instant, the scaled call earns exactly `r` times the unscaled.
        let base = PairState {
            stability: 5.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let at = 10 * DAY_MS;
        let r = retrievability(&base, at);

        let mut scaled = base;
        scaled.apply_implicit(w().bare_read, false, 0.0, at, true);
        let mut flat = base;
        flat.apply_implicit(w().bare_read, false, 0.0, at, false);

        let ratio = (scaled.stability - 5.0) / (flat.stability - 5.0);
        assert!((ratio - r).abs() < 1e-9, "expected ×{r}, got ×{ratio}");
    }

    #[test]
    fn bare_credit_peaks_in_the_middle_and_fades_at_both_ends() {
        // Deliberately humped, and worth pinning because it is the property
        // that makes a flat weight wrong in BOTH directions: a word you
        // certainly knew has little left to strengthen, and one you certainly
        // did not was probably never retrieved.
        let gain = |elapsed_days: f64| {
            let base = PairState {
                stability: 5.0,
                difficulty: 5.0,
                anchor_ms: 0,
                reviews: 1,
            };
            let mut s = base;
            s.apply_implicit(
                w().bare_read,
                false,
                0.0,
                (elapsed_days * DAY_MS as f64) as i64,
                true,
            );
            s.stability - 5.0
        };
        let certain = gain(0.05); // r ≈ 1.00
        let middle = gain(90.0); // r ≈ 0.44
        let gone = gain(5000.0); // r ≈ 0.07

        assert!(
            middle > certain,
            "middle {middle} should beat near-certain {certain}"
        );
        assert!(
            middle > gone,
            "middle {middle} should beat long-gone {gone}"
        );
    }

    #[test]
    fn bare_anchor_reset_is_partial_by_retrievability() {
        let base = PairState {
            stability: 5.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let at = 20 * DAY_MS;
        let r = retrievability(&base, at);

        let mut bare = base;
        bare.apply_implicit(w().bare_read, false, 0.0, at, false);
        let expected_anchor = (at as f64 * r) as i64;
        assert!(
            (bare.anchor_ms - expected_anchor).abs() < 2,
            "partial reset ∝ R"
        );

        let mut glossed = base;
        glossed.apply_implicit(w().glossed, true, 0.0, at, false);
        assert_eq!(glossed.anchor_ms, at, "aided contexts reset fully");
    }

    #[test]
    fn hover_bumps_difficulty_others_do_not() {
        let base = PairState {
            stability: 5.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let mut hover = base;
        hover.apply_implicit(
            w().hover_glossed,
            true,
            w().hover_difficulty_step,
            DAY_MS,
            false,
        );
        assert!(
            (hover.difficulty - (5.0 + 0.25 * 2.0 * FSRS_WEIGHTS[6])).abs()
                < 1e-9
        );

        let mut glossed = base;
        glossed.apply_implicit(w().glossed, true, 0.0, DAY_MS, false);
        assert_eq!(glossed.difficulty, 5.0);
    }

    // ---- hover-gloss as a partial "Again" --------------------------------
    //
    // Revealing a gloss on demand is the clearest evidence the log ever
    // carries that a word was NOT known. Until 2026-08-18 the scheduler read
    // it as reinforcement and pushed the card's next review FURTHER out. These
    // pin the corrected reading — and, just as importantly, pin that the
    // correction reaches only rows that carry a qualifying measured dwell.

    fn hover_enc(
        surface: &str,
        gloss: Option<&str>,
        dwell_ms: Option<i64>,
        at: i64,
    ) -> TokenEncounter {
        let mut e = enc(surface, EncounterContext::HoverGlossed, gloss, at);
        e.hover_dwell_ms = dwell_ms;
        e
    }

    #[test]
    fn a_held_hover_lowers_stability_where_a_flick_still_raises_it() {
        let base = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let at = 10 * DAY_MS;

        let mut held = base;
        held.apply_hover_lapse(w().hover_lapse, at);

        let mut flick = base;
        flick.apply_implicit(
            w().hover_glossed,
            true,
            w().hover_difficulty_step,
            at,
            false,
        );

        assert!(
            held.stability < base.stability,
            "a held hover must LOWER stability: {}",
            held.stability
        );
        assert!(
            flick.stability > base.stability,
            "today's path still raises it: {}",
            flick.stability
        );
    }

    #[test]
    fn hover_lapse_scales_between_no_change_and_a_full_again() {
        let base = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let at = 10 * DAY_MS;
        let full = lapse_stability(
            base.stability,
            base.difficulty,
            retrievability(&base, at),
        );

        let mut none = base;
        none.apply_hover_lapse(0.0, at);
        assert!(
            (none.stability - base.stability).abs() < 1e-9,
            "lambda 0 leaves stability alone"
        );

        let mut all = base;
        all.apply_hover_lapse(1.0, at);
        assert!(
            (all.stability - full).abs() < 1e-9,
            "lambda 1 IS the Again lapse"
        );

        let mut half = base;
        half.apply_hover_lapse(0.5, at);
        assert!(
            (half.stability - (base.stability + 0.5 * (full - base.stability)))
                .abs()
                < 1e-9
        );
    }

    #[test]
    fn hover_lapse_raises_difficulty_by_lambda_of_the_again_step() {
        let base = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let mut card = base;
        card.apply_hover_lapse(0.6, 10 * DAY_MS);
        assert!(
            (card.difficulty - (5.0 + 0.6 * 2.0 * FSRS_WEIGHTS[6])).abs()
                < 1e-9
        );
    }

    #[test]
    fn hover_lapse_resets_the_anchor_but_is_not_a_graded_review() {
        let base = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        let at = 10 * DAY_MS;
        let mut card = base;
        card.apply_hover_lapse(w().hover_lapse, at);
        assert_eq!(card.anchor_ms, at, "the meaning WAS shown — full reset");
        assert_eq!(
            card.reviews, base.reviews,
            "an encounter never counts as a graded review"
        );
    }

    #[test]
    fn only_a_hover_held_past_the_threshold_lapses() {
        let stability_after = |dwell_ms: Option<i64>| {
            let encounters = vec![
                enc("palabra", EncounterContext::Glossed, Some("word"), 0),
                hover_enc("palabra", Some("word"), dwell_ms, 30 * DAY_MS),
            ];
            let deck = Deck::fold("es", &encounters, &[], w(), identity);
            deck.cards[&("palabra".to_string(), Direction::Comprehension)]
                .senses
                .values()
                .next()
                .expect("a sense")
                .stability
        };

        let held = stability_after(Some(HOVER_LAPSE_MIN_DWELL_MS));
        let flick = stability_after(Some(HOVER_LAPSE_MIN_DWELL_MS - 1));
        let history = stability_after(None);

        assert!(
            held < flick,
            "a held hover ({held:.3}) must land below a flick ({flick:.3})"
        );
        assert!(
            (flick - history).abs() < 1e-9,
            "a sub-threshold hover and dwell-less history must be treated \
                 identically: {flick} vs {history}"
        );
    }

    #[test]
    fn a_tap_in_a_scene_lapses_without_a_dwell() {
        // A tap has no accidental variant, so there is nothing for a dwell
        // threshold to decide. Requiring one would mean either dropping the
        // clearest failure signal in the log or having the client invent a
        // measurement it never took.
        let stability_after = |source: Option<&str>| {
            let mut tap = hover_enc("palabra", Some("word"), None, 30 * DAY_MS);
            tap.source = source.map(str::to_string);
            let encounters = vec![
                enc("palabra", EncounterContext::Glossed, Some("word"), 0),
                tap,
            ];
            let deck = Deck::fold("es", &encounters, &[], w(), identity);
            deck.cards[&("palabra".to_string(), Direction::Comprehension)]
                .senses
                .values()
                .next()
                .expect("a sense")
                .stability
        };

        let tapped = stability_after(Some("chat:read:scene-1"));
        let hovered = stability_after(Some("episode:e1"));
        assert!(
            tapped < hovered,
            "a scene tap ({tapped:.3}) must lapse where a dwell-less hover \
                 ({hovered:.3}) does not"
        );
    }

    #[test]
    fn a_word_lapses_once_per_scene_however_often_it_is_tapped() {
        // The review's simulation: S=20d, tapped in five lines over two and a
        // half minutes. Uncapped, that ended at S≈1d with D pinned at 10 — a
        // scene repeats its register words across lines by design.
        let tap = |scene: &str, at: i64| {
            let mut e = hover_enc("palabra", Some("word"), None, at);
            e.source = Some(format!("chat:read:{scene}"));
            e
        };
        let state = |taps: Vec<TokenEncounter>| {
            let mut encounters = vec![enc(
                "palabra",
                EncounterContext::Glossed,
                Some("word"),
                0,
            )];
            encounters.extend(taps);
            let deck = Deck::fold("es", &encounters, &[], w(), identity);
            let s = deck.cards
                [&("palabra".to_string(), Direction::Comprehension)]
                .senses
                .values()
                .next()
                .expect("a sense")
                .clone();
            (s.stability, s.difficulty)
        };
        let t0 = 30 * DAY_MS;
        let once = state(vec![tap("s1", t0)]);
        let five = state((0..5).map(|i| tap("s1", t0 + i * 30_000)).collect());
        assert_eq!(once, five, "the same scene's taps stack once");

        // A different scene is a different failure, and counts.
        let two_scenes = state(vec![tap("s1", t0), tap("s2", t0 + DAY_MS)]);
        assert_ne!(two_scenes, once);

        // And the cap is in the deck, so a fold resumed mid-log agrees.
        let first = vec![
            enc("palabra", EncounterContext::Glossed, Some("word"), 0),
            tap("s1", t0),
        ];
        let rest: Vec<_> = (1..5).map(|i| tap("s1", t0 + i * 30_000)).collect();
        let mut resumed = Deck::fold("es", &first, &[], w(), identity);
        resumed.fold_more("es", &rest, &[], w(), identity);
        let r = resumed.cards
            [&("palabra".to_string(), Direction::Comprehension)]
            .senses
            .values()
            .next()
            .expect("a sense")
            .clone();
        assert_eq!((r.stability, r.difficulty), five);
    }

    #[test]
    fn only_a_scene_source_makes_a_dwell_less_reveal_a_lapse() {
        // The rest of the log is unchanged: ambient, episode and untagged
        // reveals keep the pre-SV-10 treatment, which is what the immutable
        // history was written under.
        assert!(is_deliberate_reveal(Some("chat:read:s1")));
        assert!(!is_deliberate_reveal(Some("episode:e1")));
        assert!(!is_deliberate_reveal(Some("ambient:com.apple.Music")));
        assert!(!is_deliberate_reveal(None));
    }

    #[test]
    fn the_dwell_threshold_is_the_documented_one_second() {
        // The number the founder specified. It lives at Level 2 so a cloud
        // deploy can retune it without shipping an extension release.
        assert_eq!(HOVER_LAPSE_MIN_DWELL_MS, 1_000);
    }

    #[test]
    fn depth_weights_round_trip_through_the_trainers_array() {
        let w = DepthWeights::ANCHORED;
        assert_eq!(DepthWeights::from_array(w.to_array()), w);
        assert_eq!(DepthWeights::NAMES.len(), DEPTH_WEIGHT_COUNT);
        assert_eq!(DepthWeights::BOUNDS.len(), DEPTH_WEIGHT_COUNT);
        assert_eq!(w.to_array().len(), DEPTH_WEIGHT_COUNT);
    }

    // ---- sense keys & fold ----------------------------------------------

    #[test]
    fn sense_key_normalization_merges_label_variants() {
        assert_eq!(normalize_sense_key(" To Carry "), "carry");
        assert_eq!(normalize_sense_key("carry"), "carry");
        assert_eq!(normalize_sense_key("The house"), "house");
        assert_eq!(normalize_sense_key("a while"), "while");
        // Only ONE leading article strips; real content survives.
        assert_eq!(normalize_sense_key("to the point"), "the point");
        // A bare article is not emptied out.
        assert_eq!(normalize_sense_key("the"), "the");
    }

    #[test]
    fn fold_attributes_glossed_to_pair_and_bare_to_all() {
        let encounters = vec![
            enc(
                "llevar",
                EncounterContext::Glossed,
                Some("to carry"),
                DAY_MS,
            ),
            enc(
                "llevar",
                EncounterContext::Glossed,
                Some("to wear"),
                2 * DAY_MS,
            ),
            enc("llevar", EncounterContext::Bare, None, 3 * DAY_MS),
        ];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let cards =
            &deck.cards[&("llevar".to_string(), Direction::Comprehension)];
        assert!(cards.senses.contains_key("carry"));
        assert!(cards.senses.contains_key("wear"));
        // Bare exposure counted on every existing pair.
        assert_eq!(cards.exposure["carry"], 2);
        assert_eq!(cards.exposure["wear"], 2);
        // Labels keep the raw display form.
        assert_eq!(cards.labels["carry"], "to carry");
    }

    #[test]
    fn bare_only_lemma_uses_placeholder_then_seeds_first_real_sense() {
        let encounters = vec![
            enc("nube", EncounterContext::Bare, None, DAY_MS),
            enc("nube", EncounterContext::Bare, None, 2 * DAY_MS),
        ];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let cards =
            &deck.cards[&("nube".to_string(), Direction::Comprehension)];
        let senses = cards.presentable_senses(SENSE_CAP);
        assert_eq!(senses.len(), 1);
        assert_eq!(senses[0].0, UNKNOWN_SENSE);

        // A later glossed encounter creates the real pair seeded FROM the
        // placeholder (stability carried over, not reset to scratch).
        let mut with_gloss = encounters.clone();
        with_gloss.push(enc(
            "nube",
            EncounterContext::Glossed,
            Some("cloud"),
            3 * DAY_MS,
        ));
        let deck2 = Deck::fold("es", &with_gloss, &[], w(), identity);
        let cards2 =
            &deck2.cards[&("nube".to_string(), Direction::Comprehension)];
        let senses2 = cards2.presentable_senses(SENSE_CAP);
        assert_eq!(senses2.len(), 1);
        assert_eq!(senses2[0].0, "cloud");
        let placeholder_s = cards2.senses[UNKNOWN_SENSE].stability;
        assert!(
            senses2[0].1.stability >= placeholder_s,
            "seeded from placeholder + boost"
        );
    }

    #[test]
    fn review_events_apply_full_updates_and_cross_direction() {
        let reviews =
            vec![rev("llevar", "to carry", Direction::Production, 3, DAY_MS)];
        let deck = Deck::fold("es", &[], &reviews, w(), identity);

        let prod = &deck.cards[&("llevar".to_string(), Direction::Production)];
        let prod_state = prod.senses["carry"];
        assert_eq!(prod_state.reviews, 1);
        assert_eq!(prod_state.stability, initial_stability(3));

        // Production review implicitly touched comprehension at w=1.0.
        let comp =
            &deck.cards[&("llevar".to_string(), Direction::Comprehension)];
        assert!(comp.senses.contains_key("carry"));
        assert_eq!(comp.senses["carry"].reviews, 0, "implicit, not graded");
    }

    #[test]
    fn review_context_encounters_are_ignored_by_the_fold() {
        let encounters = vec![enc(
            "llevar",
            EncounterContext::ReviewComprehension,
            Some("to carry"),
            DAY_MS,
        )];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        assert!(deck.cards.is_empty(), "review encounters are exposure-only");
    }

    // ---- urgency & session ----------------------------------------------

    #[test]
    fn issue_example_fresh_hover_beats_old_reinforced() {
        // "hover-glossed yesterday" vs "seen two weeks ago, reinforced 4×".
        let now = 30 * DAY_MS;
        let fresh = PairState {
            stability: initial_stability(1),
            difficulty: initial_difficulty(3),
            anchor_ms: now - DAY_MS,
            reviews: 0,
        };
        let mut old = PairState {
            stability: 2.0,
            difficulty: 5.0,
            anchor_ms: 0,
            reviews: 1,
        };
        for i in 1..=4 {
            old.apply_review(3, i * 5 * DAY_MS);
        }
        let t_alt = now + 2 * DAY_MS;
        assert!(
            urgency(&fresh, now, t_alt) > urgency(&old, now, t_alt),
            "fresh weak word must be more urgent"
        );
    }

    #[test]
    fn session_selects_the_top_ranked_and_respects_size() {
        let mut encounters = Vec::new();
        // 10 words hovered at staggered ages → distinct urgencies.
        for i in 0..10 {
            encounters.push(enc(
                &format!("palabra{i}"),
                EncounterContext::Glossed,
                Some(&format!("word{i}")),
                (i as i64 + 1) * DAY_MS,
            ));
        }
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        // EPOCH-relative: `enc` stamps `EPOCH + at`, so a bare `40 * DAY_MS`
        // puts "now" decades BEFORE the cards. `retrievability` clamps elapsed
        // at zero, so every card read as R = 1.0 — perfectly known, nothing
        // due. Harmless while selection ignored due-ness; the SV-45 due gate
        // turned it into an empty session.
        let now = EPOCH + 40 * DAY_MS;
        let session = session(
            &deck,
            Direction::Comprehension,
            5,
            now,
            20.0,
            42,
            0.0,
            |_| false,
        );
        assert_eq!(session.len(), 5);
        // All selected are comprehension cards with 1 sense each.
        for card in &session {
            assert_eq!(card.direction, Direction::Comprehension);
            assert_eq!(card.senses.len(), 1);
        }
        let session2 = self::tests::session(
            &deck,
            Direction::Comprehension,
            5,
            now,
            20.0,
            42,
            0.0,
            |_| false,
        );
        assert_eq!(session, session2, "same seed ⇒ deterministic");
    }

    #[test]
    fn due_at_ms_is_the_ninety_percent_retention_instant() {
        let mut state =
            PairState::seeded_at(1_000 * DAY_MS, w().passive_seed_stability);
        state.stability = 7.0;
        let due = due_at_ms(&state);
        // Round-trip through the forward curve: at `due`, retrievability must
        // be the desired-retention line the backlog is defined by.
        assert!(
            (retrievability(&state, due) - DESIRED_RETENTION).abs() < 1e-6,
            "R(due) = {} should be {DESIRED_RETENTION}",
            retrievability(&state, due)
        );
        // …and it must be in the future of the anchor, scaling with stability.
        assert!(due > state.anchor_ms);
        let mut stronger = state;
        stronger.stability = 30.0;
        assert!(
            due_at_ms(&stronger) > due,
            "a more stable card is due later"
        );
    }

    #[test]
    fn a_card_scores_the_same_alone_as_it_does_in_a_crowd() {
        // Regression. An earlier draft memoised the horizon table on a
        // QUANTISED card key, so cards of a similar shape shared whichever
        // table the first of them happened to populate — and "first" meant
        // `HashMap` iteration order. Scores silently depended on which other
        // cards were in the deck, which breaks the determinism this module
        // documents and the day-stable sessions the cloud builds on it.
        //
        // Pinned as a property rather than as a golden value: a card's gain
        // must be a function of that card and its word value, nothing else.
        let mut encounters = Vec::new();
        for i in 0..40 {
            encounters.push(enc(
                &format!("palabra{i}"),
                EncounterContext::Glossed,
                Some(&format!("word{i}")),
                (i as i64 + 1) * DAY_MS,
            ));
        }
        let full = Deck::fold("es", &encounters, &[], w(), identity);
        let now = EPOCH + 60 * DAY_MS;
        let crowd = session(
            &full,
            Direction::Comprehension,
            usize::MAX,
            now,
            20.0,
            7,
            0.0,
            |_| false,
        );
        assert_eq!(crowd.len(), 40);

        for card in &crowd {
            // The same card, folded on its own.
            let i: usize =
                card.lemma.trim_start_matches("palabra").parse().unwrap();
            let alone =
                Deck::fold("es", &encounters[i..=i], &[], w(), identity);
            let solo = session(
                &alone,
                Direction::Comprehension,
                usize::MAX,
                now,
                20.0,
                7,
                0.0,
                |_| false,
            );
            assert_eq!(solo.len(), 1);
            // Word value legitimately depends on the whole corpus, so compare
            // the retention half at a rate both sides agree on.
            let scoring_values = values_for(&full);
            let sc = SessionScoring::new(&scoring_values, 200.0);
            let scorer = GainScorer::new(now, &sc);
            let a = scorer.gain(
                &full.cards[&(card.lemma.clone(), Direction::Comprehension)]
                    .presentable_senses(SENSE_CAP)[0]
                    .1,
                1.0,
            );
            let b = scorer.gain(
                &alone.cards[&(card.lemma.clone(), Direction::Comprehension)]
                    .presentable_senses(SENSE_CAP)[0]
                    .1,
                1.0,
            );
            assert!(
                (a - b).abs() < 1e-15,
                "{} scored {a} in a deck of 40 and {b} alone",
                card.lemma
            );
        }
    }

    #[test]
    fn word_standings_cover_every_candidate_and_agree_with_the_session() {
        let mut encounters = Vec::new();
        for i in 0..10 {
            encounters.push(enc(
                &format!("palabra{i}"),
                EncounterContext::Glossed,
                Some(&format!("word{i}")),
                (i as i64 + 1) * DAY_MS,
            ));
        }
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let now = EPOCH + 40 * DAY_MS;

        let standings =
            standings(&deck, Direction::Comprehension, now, 20.0, |_| false);
        // Unbounded, unlike a session: every candidate is present.
        assert_eq!(standings.len(), 10);

        // The list and the reviewer must not disagree — this is the whole
        // reason `word_standings` reuses `assemble_session` rather than
        // recomputing the model. Both scores must match, not just the ranking
        // key: the list shows `urgency` for compatibility and orders by
        // `comprehension_gain`, so a divergence in either is a visible bug.
        let session = session(
            &deck,
            Direction::Comprehension,
            5,
            now,
            20.0,
            42,
            0.0,
            |_| false,
        );
        for card in &session {
            let s = standings
                .get(&card.lemma)
                .expect("session card must be in the standings");
            assert!(
                (s.urgency - card.urgency).abs() < 1e-12,
                "urgency must match exactly"
            );
            assert!(
                (s.comprehension_gain - card.comprehension_gain).abs() < 1e-12,
                "comprehension gain must match exactly"
            );
        }

        // The top of the standings by the RANKING KEY is the top the session
        // drew from. That key is comprehension gain (SV-45), not urgency.
        let mut ranked: Vec<_> = standings.iter().collect();
        ranked.sort_by(|a, b| {
            b.1.comprehension_gain
                .partial_cmp(&a.1.comprehension_gain)
                .unwrap()
                .then_with(|| a.0.cmp(b.0))
        });
        // Every picked card must clear the vicinity band around the cut, which
        // is exactly what `assemble_session` promises: the top-N, with
        // near-ties (within 5% of the boundary) rotated so they take turns
        // rather than starve.
        //
        // Stated as a bound rather than as set overlap on purpose. Overlap
        // assumed the scores are well spread, which was true of unbounded
        // urgency and is not true here: these ten cards differ only in when
        // they were met, so after forty days they sit at nearly the same
        // retrievability and the band legitimately spans all of them. An
        // overlap assertion would be measuring the test deck, not the code.
        let boundary = ranked[4].1.comprehension_gain;
        let floor = boundary - boundary.abs() * 0.05;
        for card in &session {
            assert!(
                card.comprehension_gain >= floor,
                "{} was selected at gain {} but the cut is {boundary} (band \
                     floor {floor})",
                card.lemma,
                card.comprehension_gain
            );
        }

        // Every standing carries a real due instant.
        for (lemma, s) in &standings {
            assert!(s.due_at_ms > 0, "{lemma} has no due instant");
            assert!(s.retrievability > 0.0 && s.retrievability <= 1.0);
        }
    }

    #[test]
    fn word_standings_report_one_card_not_three() {
        // The trio must describe the SAME sense — the governing (lowest
        // stability) one, which is also what `known_lemmas` judges. Mixing
        // "weakest stability, weakest retrievability, hardest difficulty"
        // would print a row describing no card that exists.
        let now = 100 * DAY_MS;
        let mut deck = Deck::default();
        let cards = deck
            .cards
            .entry((String::from("llevar"), Direction::Comprehension))
            .or_default();
        // The weak sense is ALSO the easier one, so a row that mixed sources
        // would report difficulty 9 next to stability 2.
        cards.senses.insert(
            "carry".into(),
            PairState {
                stability: 300.0,
                difficulty: 9.0,
                anchor_ms: now - DAY_MS,
                reviews: 4,
            },
        );
        cards.senses.insert(
            "wear".into(),
            PairState {
                stability: 2.0,
                difficulty: 3.0,
                anchor_ms: now - DAY_MS,
                reviews: 1,
            },
        );
        cards.labels.insert("carry".into(), "to carry".into());
        cards.labels.insert("wear".into(), "to wear".into());
        cards.exposure.insert("carry".into(), 5);
        cards.exposure.insert("wear".into(), 5);

        let wear = cards.senses["wear"];
        let earliest = cards.senses.values().map(due_at_ms).min().unwrap();

        let standings =
            standings(&deck, Direction::Comprehension, now, 20.0, |_| false);
        let s = &standings["llevar"];
        assert_eq!(s.stability, 2.0, "governing sense is the least stable one");
        assert_eq!(
            s.difficulty, 3.0,
            "…and its difficulty comes from the same card"
        );
        assert!(
            (s.retrievability - retrievability(&wear, now)).abs() < 1e-12,
            "…as does its retrievability"
        );

        // Due is deliberately the EARLIEST across senses, not the governing
        // sense's — it answers "when does this word next need attention".
        assert_eq!(s.due_at_ms, earliest);
    }

    #[test]
    fn word_standings_respect_the_exclusion_hook() {
        let encounters = vec![
            enc("nube", EncounterContext::Glossed, Some("cloud"), DAY_MS),
            enc("lluvia", EncounterContext::Glossed, Some("rain"), DAY_MS),
        ];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let standings = standings(
            &deck,
            Direction::Comprehension,
            10 * DAY_MS,
            20.0,
            |l| l == "nube",
        );
        assert!(!standings.contains_key("nube"));
        assert!(standings.contains_key("lluvia"));
    }

    #[test]
    fn exclusion_hook_filters_lemmas() {
        let encounters = vec![
            enc("Elena", EncounterContext::Bare, None, DAY_MS),
            enc("Elena", EncounterContext::Bare, None, 2 * DAY_MS),
            enc("nube", EncounterContext::Glossed, Some("cloud"), DAY_MS),
        ];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        assert!(is_probable_proper_noun(&deck, "elena"));
        assert!(!is_probable_proper_noun(&deck, "nube"));
        // EPOCH-relative, for the reason spelled out in
        // `session_selects_the_top_ranked_and_respects_size`.
        let session = session(
            &deck,
            Direction::Comprehension,
            10,
            EPOCH + 10 * DAY_MS,
            20.0,
            1,
            0.0,
            |l| is_probable_proper_noun(&deck, l),
        );
        assert!(session.iter().all(|c| c.lemma != "elena"));
        assert!(session.iter().any(|c| c.lemma == "nube"));
    }

    #[test]
    fn sense_cap_keeps_top_three_by_exposure() {
        let mut encounters = Vec::new();
        for (i, g) in ["one", "two", "three", "four"].iter().enumerate() {
            for rep in 0..(4 - i) {
                encounters.push(enc(
                    "banco",
                    EncounterContext::Glossed,
                    Some(g),
                    (i as i64 * 10 + rep as i64 + 1) * DAY_MS,
                ));
            }
        }
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let cards =
            &deck.cards[&("banco".to_string(), Direction::Comprehension)];
        let senses = cards.presentable_senses(SENSE_CAP);
        assert_eq!(senses.len(), 3);
        assert!(
            senses.iter().all(|(k, _)| *k != "four"),
            "lowest-exposure sense dropped"
        );
    }

    // ---- proficiency, throughput, histogram ------------------------------

    #[test]
    fn histogram_bins_are_fixed_so_progress_is_visible() {
        // The founder's requirement: reviewing should visibly slide the curve
        // LEFT. That is impossible on a self-normalizing axis — the old bins
        // spanned the observed min..max of urgency, so the shape always
        // refilled the width no matter what the user did.
        let mut deck = Deck::default();
        let now = 100 * DAY_MS;
        let mut put = |lemma: &str, stability: f64, anchor_ms: i64| {
            let cards = deck
                .cards
                .entry((lemma.to_string(), Direction::Comprehension))
                .or_default();
            cards.senses.insert(
                "g".into(),
                PairState {
                    stability,
                    difficulty: 5.0,
                    anchor_ms,
                    reviews: 1,
                },
            );
            cards.labels.insert("g".into(), "gloss".into());
        };
        // Three badly-decayed words: long past due, so deficit is near 1.
        put("a", 1.0, now - 60 * DAY_MS);
        put("b", 1.0, now - 60 * DAY_MS);
        put("c", 1.0, now - 60 * DAY_MS);

        let (backlog, bins) =
            histogram(&deck, Direction::Comprehension, now, 20.0, 10, |_| {
                false
            });
        assert_eq!(backlog, 3);
        assert_eq!(
            bins.len(),
            10,
            "every bin is emitted, including empty ones"
        );
        // Fixed edges, independent of the data.
        assert!((bins[0].bin_min - 0.0).abs() < 1e-9);
        assert!((bins[9].bin_max - 1.0).abs() < 1e-9);
        // All the mass sits on the RIGHT half — these words are mostly gone.
        let right: u64 = bins[5..].iter().map(|b| b.count).sum();
        assert_eq!(right, 3, "forgotten words belong on the right: {bins:?}");
        assert_eq!(bins[0].count, 0);

        // Now review them: retrievability jumps to ~1, deficit to ~0.
        for lemma in ["a", "b", "c"] {
            let cards = deck
                .cards
                .get_mut(&(lemma.to_string(), Direction::Comprehension))
                .unwrap();
            let state = cards.senses.get_mut("g").unwrap();
            state.anchor_ms = now;
            state.stability = 30.0;
        }
        let (_, after) =
            histogram(&deck, Direction::Comprehension, now, 20.0, 10, |_| {
                false
            });
        assert_eq!(after.len(), 10);
        assert_eq!(
            after[0].count, 3,
            "reviewing moved the mass to the left: {after:?}"
        );
        assert_eq!(after[5..].iter().map(|b| b.count).sum::<u64>(), 0);
        // …and the axis did NOT rescale to follow it, which is the whole point.
        assert!((after[0].bin_min - 0.0).abs() < 1e-9);
        assert!((after[9].bin_max - 1.0).abs() < 1e-9);
    }

    #[test]
    fn histogram_emits_empty_bins_rather_than_stopping_short() {
        // "Don't just make the curve disappear; lower it to 0 instead."
        // One word, well remembered: bin 0 has it, bins 1..9 are present with
        // count 0 so the curve descends to the axis rather than ending.
        let mut deck = Deck::default();
        let now = 100 * DAY_MS;
        let cards = deck
            .cards
            .entry(("fresco".to_string(), Direction::Comprehension))
            .or_default();
        cards.senses.insert(
            "g".into(),
            PairState {
                stability: 100.0,
                difficulty: 5.0,
                anchor_ms: now,
                reviews: 2,
            },
        );
        cards.labels.insert("g".into(), "fresh".into());

        let (_, bins) =
            histogram(&deck, Direction::Comprehension, now, 20.0, 10, |_| {
                false
            });
        assert_eq!(bins.len(), 10);
        assert_eq!(bins[0].count, 1);
        assert!(bins[1..].iter().all(|b| b.count == 0));
    }

    #[test]
    fn an_empty_deck_still_yields_a_full_axis() {
        let deck = Deck::default();
        let (backlog, bins) =
            histogram(&deck, Direction::Comprehension, 0, 20.0, 10, |_| false);
        assert_eq!(backlog, 0);
        assert_eq!(bins.len(), 10, "the axis exists even with nothing on it");
        assert!(bins.iter().all(|b| b.count == 0));
    }

    #[test]
    fn known_lemmas_uses_the_weakest_sense_not_the_mean() {
        // A word whose senses AVERAGE above any bar can still have one sense
        // that is nowhere near learned. Known has to be a floor, or the
        // coverage chart claims vocabulary the user does not have.
        let mut deck = Deck::default();
        let key = (String::from("llevar"), Direction::Comprehension);
        let cards = deck.cards.entry(key).or_default();
        let now = 100 * DAY_MS;
        // One sense rock solid, one barely started.
        cards.senses.insert(
            "carry".into(),
            PairState {
                stability: 400.0,
                difficulty: 5.0,
                anchor_ms: now - DAY_MS,
                reviews: 3,
            },
        );
        cards.senses.insert(
            "wear".into(),
            PairState {
                stability: 0.4,
                difficulty: 8.0,
                anchor_ms: now - 30 * DAY_MS,
                reviews: 1,
            },
        );
        cards.labels.insert("carry".into(), "to carry".into());
        cards.labels.insert("wear".into(), "to wear".into());

        let mean = proficiency_map(&deck, now)["llevar"];
        assert!(mean > 0.4, "the strong sense drags the mean up: {mean}");
        assert!(
            !known_lemmas(&deck, Direction::Comprehension).contains("llevar"),
            "a word with an unlearned sense is not known"
        );
    }

    /// Exposures of one kind at a fixed spacing until the word matures, or
    /// `None` if it never does within `cap`.
    fn exposures_to_maturity(
        ctx: EncounterContext,
        gloss: Option<&str>,
        spacing_days: i64,
        cap: i64,
    ) -> Option<i64> {
        let mut encounters = Vec::new();
        for i in 0..cap {
            encounters.push(enc(
                "palabra",
                ctx,
                gloss,
                (i + 1) * spacing_days * DAY_MS,
            ));
            let deck = Deck::fold("es", &encounters, &[], w(), identity);
            if known_lemmas(&deck, Direction::Comprehension).contains("palabra")
            {
                return Some(i + 1);
            }
        }
        None
    }

    #[test]
    fn passive_exposure_reaches_maturity_slowly() {
        // Founder's challenge to an earlier version of the UI copy, which
        // claimed passive exposure could never reach "known": in reality you
        // do eventually learn a word you keep hearing, and `apply_implicit`
        // models that — it multiplies stability by `1 + weight·(sinc − 1)`, so
        // fractional credit still compounds. The claim was wrong and the copy
        // was fixed; this pins the actual behaviour so it can't drift back.
        let weekly =
            exposures_to_maturity(EncounterContext::Glossed, Some("g"), 7, 400)
                .expect("glossed exposure must eventually mature a word");
        assert!(
            (10..=25).contains(&weekly),
            "≈14 weekly glossed encounters should mature a word, got {weekly}"
        );

        // Bare exposure is now FASTER than glossed — ~8 weekly encounters
        // against ~14. That reversal is the point of scaling bare by
        // retrievability: once a word is holding at all, meeting it unaided
        // and carrying on is a successful retrieval, and retrieval beats being
        // shown the answer. Under the old flat 0.05 this was backwards, and
        // this assertion used to encode the backwards version.
        let bare = exposures_to_maturity(EncounterContext::Bare, None, 7, 400)
            .expect("bare exposure must mature a word");
        assert!(
            bare < weekly,
            "unaided repetition ({bare}) should now beat aided ({weekly})"
        );
    }

    #[test]
    fn spacing_beats_volume_for_passive_exposure() {
        // The spacing effect, which is the single most-replicated finding the
        // product is built on. FSRS gets it for free: stability gains are
        // largest when retrievability is LOW at review time, so the same
        // encounters spread out are worth far more than the same encounters
        // crammed together. If this ever inverts, the scheduler has a bug.
        let daily =
            exposures_to_maturity(EncounterContext::Glossed, Some("g"), 1, 400)
                .expect("daily exposure matures eventually");
        let weekly =
            exposures_to_maturity(EncounterContext::Glossed, Some("g"), 7, 400)
                .expect("weekly exposure matures eventually");
        assert!(
            weekly * 3 < daily,
            "spaced exposure must be dramatically cheaper: {weekly} weekly vs \
                 {daily} daily"
        );
    }

    #[test]
    fn repeated_hover_lookups_make_a_word_harder() {
        // Why hover-glossed can be SLOWER to mature than plain glossed despite
        // carrying twice the weight: each hover is evidence of failed recall
        // and applies a fraction of the Again difficulty step, and stability
        // gains shrink as difficulty rises. Needing to look a word up over and
        // over is exactly what "this item is hard for me" means.
        let mut encounters = Vec::new();
        for i in 0..20i64 {
            encounters.push(enc(
                "palabra",
                EncounterContext::HoverGlossed,
                Some("g"),
                (i + 1) * DAY_MS,
            ));
        }
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let cards =
            &deck.cards[&("palabra".to_string(), Direction::Comprehension)];
        let hovered = cards.senses.values().next().expect("a sense").difficulty;

        let mut plain = Vec::new();
        for i in 0..20i64 {
            plain.push(enc(
                "palabra",
                EncounterContext::Glossed,
                Some("g"),
                (i + 1) * DAY_MS,
            ));
        }
        let deck = Deck::fold("es", &plain, &[], w(), identity);
        let cards =
            &deck.cards[&("palabra".to_string(), Direction::Comprehension)];
        let shown = cards.senses.values().next().expect("a sense").difficulty;

        assert!(
            hovered > shown,
            "hovering ({hovered:.2}) must raise difficulty \
             above passive ({shown:.2})"
        );
    }

    #[test]
    fn known_lemmas_is_ankis_maturity_line() {
        // Known must mean the same thing however a word got there: an imported
        // Anki card counts as known at MATURE_INTERVAL_DAYS (21), so a word
        // earned here must too. Under FSRS-4.5 at 0.9 retention the interval
        // IS the stability, which is what makes the two comparable at all.
        assert_eq!(
            MATURE_STABILITY_DAYS,
            crate::vocab::MATURE_INTERVAL_DAYS as f64
        );

        let mut deck = Deck::default();
        let mut put = |lemma: &str, stability: f64| {
            let cards = deck
                .cards
                .entry((lemma.to_string(), Direction::Comprehension))
                .or_default();
            cards.senses.insert(
                "gloss".into(),
                PairState {
                    stability,
                    difficulty: 5.0,
                    anchor_ms: 0,
                    reviews: 2,
                },
            );
            cards.labels.insert("gloss".into(), "gloss".into());
        };
        put("justo_bajo", MATURE_STABILITY_DAYS - 0.01);
        put("justo", MATURE_STABILITY_DAYS);
        put("maduro", 90.0);

        let known = known_lemmas(&deck, Direction::Comprehension);
        assert!(!known.contains("justo_bajo"), "below the line is not known");
        assert!(
            known.contains("justo"),
            "the line itself counts, as in Anki"
        );
        assert!(known.contains("maduro"));
    }

    #[test]
    fn a_word_met_once_is_not_known_however_recently() {
        // The reason this is stability and not retrievability. A single
        // passive exposure leaves retrievability at ~1.0 for a while, so the
        // old predicate called a word met five minutes ago "known" and then
        // un-called it the next day. Stability is the durable question.
        let now = 100 * DAY_MS;
        let encounters = vec![enc(
            "efimero",
            EncounterContext::Glossed,
            Some("ephemeral"),
            now,
        )];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);

        let cards =
            &deck.cards[&("efimero".to_string(), Direction::Comprehension)];
        let state = cards.presentable_senses(SENSE_CAP)[0].1;
        assert!(
            retrievability(state, now) > DESIRED_RETENTION,
            "a just-met word IS momentarily retrievable — that was the trap"
        );
        assert!(
            !known_lemmas(&deck, Direction::Comprehension).contains("efimero"),
            "…but one exposure is not three weeks of stability"
        );
    }

    #[test]
    fn known_lemmas_does_not_decay_with_the_passage_of_time_alone() {
        // Complement of the above: maturity, once earned, is not lost merely
        // by not showing up. (Lapses still reduce stability — that is the
        // path back out, and it requires evidence.)
        let mut deck = Deck::default();
        let cards = deck
            .cards
            .entry((String::from("gato"), Direction::Comprehension))
            .or_default();
        cards.senses.insert(
            "cat".into(),
            PairState {
                stability: 200.0,
                difficulty: 5.0,
                anchor_ms: 0,
                reviews: 2,
            },
        );
        cards.labels.insert("cat".into(), "cat".into());

        // The predicate takes no `now` at all — which is the point, and is why
        // this property is structural rather than a range check.
        assert!(known_lemmas(&deck, Direction::Comprehension).contains("gato"));
    }

    #[test]
    fn proficiency_is_exposure_weighted_and_bounded() {
        let encounters = vec![
            enc(
                "llevar",
                EncounterContext::Glossed,
                Some("to carry"),
                DAY_MS,
            ),
            enc(
                "llevar",
                EncounterContext::Glossed,
                Some("to carry"),
                2 * DAY_MS,
            ),
            enc(
                "llevar",
                EncounterContext::Glossed,
                Some("to wear"),
                2 * DAY_MS,
            ),
        ];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let prof = proficiency_map(&deck, EPOCH + 3 * DAY_MS);
        let p = prof["llevar"];
        assert!(p > 0.0 && p <= 1.0);

        // Dominant strong sense outweighs a rare weak one: rate "carry"
        // repeatedly Good, then check proficiency sits nearer carry's R.
        let reviews = vec![
            rev(
                "llevar",
                "to carry",
                Direction::Comprehension,
                3,
                3 * DAY_MS,
            ),
            rev(
                "llevar",
                "to carry",
                Direction::Comprehension,
                3,
                10 * DAY_MS,
            ),
        ];
        let deck2 = Deck::fold("es", &encounters, &reviews, w(), identity);
        let now = EPOCH + 12 * DAY_MS;
        let cards =
            &deck2.cards[&("llevar".to_string(), Direction::Comprehension)];
        let r_carry = retrievability(&cards.senses["carry"], now);
        let r_wear = retrievability(&cards.senses["wear"], now);
        let p2 = proficiency_map(&deck2, now)["llevar"];
        assert!(r_carry > r_wear);
        assert!(
            p2 > (r_carry + r_wear) / 2.0,
            "weighting leans toward the dominant sense"
        );
    }

    #[test]
    fn measured_throughput_is_none_before_any_history() {
        // The UI needs to tell "you review 20/day" from "we had to guess 20".
        let deck = Deck::default();
        assert_eq!(deck.measured_throughput_per_day(100 * DAY_MS, 14), None);
        assert_eq!(deck.throughput_per_day(100 * DAY_MS, 14, 20.0), 20.0);
    }

    #[test]
    fn throughput_defaults_then_tracks_history() {
        let deck = Deck::fold("es", &[], &[], w(), identity);
        assert_eq!(
            deck.throughput_per_day(EPOCH + 100 * DAY_MS, 14, 20.0),
            20.0
        );

        // Ten DISTINCT words over six spanned days.
        let reviews: Vec<ReviewEvent> = (0..10)
            .map(|i| {
                rev(
                    &format!("w{i}"),
                    "y",
                    Direction::Comprehension,
                    3,
                    (95 + i / 2) * DAY_MS,
                )
            })
            .collect();
        let deck2 = Deck::fold("es", &[], &reviews, w(), identity);
        let tp = deck2.throughput_per_day(EPOCH + 100 * DAY_MS, 14, 20.0);
        assert!(
            (tp - 10.0 / 6.0).abs() < 1e-9,
            "10 words over 6 spanned days, got {tp}"
        );
    }

    #[test]
    fn the_deck_remembers_the_form_and_line_a_word_was_last_met_in() {
        // A card is keyed and scheduled by lemma, which is the wrong thing to
        // show: the learner heard `mía`, and `mío` is a word they may never
        // have seen written. The fold carries the encounter back out so the
        // prompt can be the form, in the sentence it arrived in.
        let mut first = enc("mío", EncounterContext::Bare, None, DAY_MS);
        first.surface = "mías".into();
        first.source = Some("episode:Show/Ep1:line:12".into());
        let mut latest = enc("mío", EncounterContext::Bare, None, 5 * DAY_MS);
        latest.surface = "mía".into();
        latest.source = Some("episode:Show/Ep2:line:412".into());

        // A real lemmatizer, since the whole point is that the form the
        // learner met differs from the lemma the card is keyed by.
        let posesivo = |_: &TokenEncounter| Some("mío".to_string());
        let deck = Deck::fold(
            "es",
            &[first.clone(), latest.clone()],
            &[],
            w(),
            posesivo,
        );
        let seen = &deck.encountered_as["mío"];
        // BOTH forms are kept, so successive reviews can rotate between them —
        // a card that always prompts `mía` teaches `mía`, not `mío`.
        assert_eq!(
            seen.len(),
            2,
            "distinct forms must all be available to prompt with"
        );
        assert_eq!(seen[0].surface, "mía", "most recent first");
        assert_eq!(
            seen[0].source.as_deref(),
            Some("episode:Show/Ep2:line:412")
        );
        assert_eq!(seen[0].at_ms, EPOCH + 5 * DAY_MS);
        assert_eq!(seen[1].surface, "mías");

        // Meeting a form again in a NEW line adds that line to the form's own
        // group and floats the group to the front — the form is what the
        // learner just met, and the sentence is a second way to show it.
        let mut again = enc("mío", EncounterContext::Bare, None, 9 * DAY_MS);
        again.surface = "mías".into();
        again.source = Some("episode:Show/Ep3:line:7".into());
        let deck =
            Deck::fold("es", &[first, latest, again], &[], w(), posesivo);
        let seen = &deck.encountered_as["mío"];
        assert_eq!(
            seen.len(),
            3,
            "a second line for a known form is a second slot"
        );
        assert_eq!(seen[0].surface, "mías");
        assert_eq!(seen[0].source.as_deref(), Some("episode:Show/Ep3:line:7"));
        assert_eq!(
            seen[1].surface, "mías",
            "the form's lines stay together, newest first"
        );
        assert_eq!(seen[1].source.as_deref(), Some("episode:Show/Ep1:line:12"));

        // Bounded: a word met in many forms keeps the freshest few.
        let many: Vec<_> = (0..20)
            .map(|i| {
                let mut e =
                    enc("x", EncounterContext::Bare, None, (i + 1) * DAY_MS);
                e.surface = format!("form{i}");
                e
            })
            .collect();
        let deck = Deck::fold("es", &many, &[], w(), |_| Some("x".to_string()));
        assert_eq!(deck.encountered_as["x"].len(), MAX_FORM_REFS);
        assert_eq!(
            deck.encountered_as["x"][0].surface, "form19",
            "freshest kept"
        );

        // A source that addresses no line is still carried verbatim — whether
        // it resolves is the client's problem, not the scheduler's.
        let mut ambient = enc("perro", EncounterContext::Bare, None, DAY_MS);
        ambient.source = Some("ambient:Spotify".into());
        let deck = Deck::fold("es", &[ambient], &[], w(), identity);
        assert_eq!(
            deck.encountered_as["perro"][0].source.as_deref(),
            Some("ambient:Spotify")
        );

        // A word that reached the deck without any encounter has no form to
        // show, and must not fabricate one.
        assert!(Deck::fold("es", &[], &[], w(), identity)
            .encountered_as
            .is_empty());
    }

    #[test]
    fn a_word_met_in_only_one_form_still_offers_several_lines() {
        // Rotation's job is to vary what a card shows, and most words are met
        // in exactly one form. Keeping one line per form would freeze those
        // cards on a single sentence forever — the case that needs rotation
        // most is the one a form-only rule cannot help at all.
        let lines: Vec<_> = (0..4)
            .map(|i| {
                let mut e =
                    enc("mío", EncounterContext::Bare, None, (i + 1) * DAY_MS);
                e.surface = "mía".into();
                e.source = Some(format!("episode:Show/Ep1:line:{i}"));
                e
            })
            .collect();
        let deck =
            Deck::fold("es", &lines, &[], w(), |_| Some("mío".to_string()));
        let seen = &deck.encountered_as["mío"];
        assert_eq!(
            seen.len(),
            MAX_LINES_PER_FORM,
            "one form, several sentences"
        );
        assert_eq!(
            seen[0].source.as_deref(),
            Some("episode:Show/Ep1:line:3"),
            "newest line first"
        );
        assert!(seen.iter().all(|v| v.surface == "mía"), "still one form");
    }

    #[test]
    fn meeting_the_same_line_again_refreshes_it_rather_than_taking_a_slot() {
        // Slots are per LINE now, so the guard that used to come free from
        // deduplicating on surface has to be stated: the re-listen loop
        // re-posts the same (surface, source) on every replay, and a word can
        // be heard hundreds of times in one episode. Without this the budget
        // fills with copies of a single sentence.
        let same: Vec<_> = (0..500)
            .map(|i| {
                let mut e = enc(
                    "perro",
                    EncounterContext::Bare,
                    None,
                    (i + 1) * DAY_MS,
                );
                e.source = Some("episode:Show/Ep1:line:3".into());
                e
            })
            .collect();
        let deck = Deck::fold("es", &same, &[], w(), identity);
        let seen = &deck.encountered_as["perro"];
        assert_eq!(seen.len(), 1, "one line, one slot");
        assert_eq!(
            seen[0].at_ms,
            EPOCH + 500 * DAY_MS,
            "refreshed to the newest hearing"
        );
    }

    #[test]
    fn the_ref_budget_is_spent_breadth_first_so_no_form_is_lost() {
        // 5 forms x 3 lines = 15 candidates for a budget of 8. Truncating the
        // flat most-recent-first list would keep 8 lines belonging to two or
        // three forms and drop whole forms — exactly backwards, since the
        // rotation's primary axis is the FORM. Deliberately uneven so a
        // per-group quota of 8/5 cannot pass this by accident.
        let mut evs = Vec::new();
        let mut at = 0;
        for form in 0..5 {
            for line in 0..(form + 1).min(3) {
                at += DAY_MS;
                let mut e = enc("x", EncounterContext::Bare, None, at);
                e.surface = format!("form{form}");
                e.source = Some(format!("episode:E:line:{form}-{line}"));
                evs.push(e);
            }
        }
        let deck = Deck::fold("es", &evs, &[], w(), |_| Some("x".to_string()));
        let seen = &deck.encountered_as["x"];
        assert_eq!(seen.len(), MAX_FORM_REFS, "the whole budget is spent");
        let forms: std::collections::HashSet<_> =
            seen.iter().map(|v| v.surface.as_str()).collect();
        assert_eq!(
            forms.len(),
            5,
            "every form met must keep at least one line, got {seen:?}"
        );
    }

    #[test]
    fn the_reviewers_own_playback_is_not_a_form_the_learner_met() {
        // The reviewer posts back its own card audio (`review_audio`) and line
        // replay (`line_incidental`) with a `review:tts`/`review:clip` source
        // that addresses no line. Those are real CONTACT — they move exposure
        // — but they are not forms met in the wild, and being the freshest
        // encounter of the exact word under review they would otherwise head
        // every reviewed card's rotation with "the lemma, no sentence".
        let mut met = enc("mío", EncounterContext::Bare, None, DAY_MS);
        met.surface = "mía".into();
        met.source = Some("episode:Show/Ep1:line:12".into());
        let mut played =
            enc("mío", EncounterContext::ReviewAudio, None, 5 * DAY_MS);
        played.source = Some("review:tts".into());
        let mut replayed =
            enc("mío", EncounterContext::LineIncidental, None, 6 * DAY_MS);
        replayed.source = Some("review:clip".into());

        let posesivo = |_: &TokenEncounter| Some("mío".to_string());
        let all = [met.clone(), played, replayed];
        let deck = Deck::fold("es", &all, &[], w(), posesivo);
        let seen = &deck.encountered_as["mío"];
        assert_eq!(seen.len(), 1, "only the form actually met in the wild");
        assert_eq!(seen[0].surface, "mía");

        // ...but hearing the word still counts as contact. Excluding these
        // from the PROMPT must not quietly stop them reinforcing the pair.
        let quiet = Deck::fold("es", &all[..1], &[], w(), posesivo);
        let exposure = |d: &Deck| -> u64 {
            d.cards[&("mío".to_string(), Direction::Comprehension)]
                .exposure
                .values()
                .sum()
        };
        assert!(
            exposure(&deck) > exposure(&quiet),
            "hearing the word is exposure even though it is not a form met"
        );
    }

    // ---- rotation order -------------------------------------------------

    fn eref(surface: &str, line: &str, day: i64) -> EncounterRef {
        EncounterRef {
            surface: surface.into(),
            source: Some(format!("episode:E:line:{line}")),
            at_ms: EPOCH + day * DAY_MS,
        }
    }

    #[test]
    fn rotation_order_visits_every_form_before_showing_one_twice() {
        // Storage is grouped by form; the rotation reads across the groups so
        // the second view of a card is a different WORD SHAPE, not the same
        // shape in a different sentence.
        let variants = vec![
            eref("mía", "l1", 9),
            eref("mía", "l2", 8),
            eref("míos", "l3", 7),
            eref("mío", "l4", 6),
            eref("mío", "l5", 5),
        ];
        let order = rotation_order(&variants, 0);

        let mut sorted = order.clone();
        sorted.sort_unstable();
        assert_eq!(
            sorted,
            (0..variants.len()).collect::<Vec<_>>(),
            "a permutation — every candidate reachable, none twice"
        );

        let first_three: Vec<_> = order[..3]
            .iter()
            .map(|&i| variants[i].surface.as_str())
            .collect();
        let distinct: std::collections::HashSet<_> =
            first_three.iter().collect();
        assert_eq!(
            distinct.len(),
            3,
            "all three forms before any repeat: {first_three:?}"
        );

        assert!(rotation_order(&[], 7).is_empty(), "no candidates, no order");
    }

    #[test]
    fn the_rotation_offset_moves_the_starting_form_not_the_starting_position() {
        // Rotating the flat slice by `offset` would start the walk mid-form
        // and open two consecutive views on the same surface. This is the
        // failure that test exists to catch.
        let variants = vec![
            eref("a", "a1", 9),
            eref("a", "a2", 8),
            eref("b", "b1", 7),
            eref("c", "c1", 6),
            eref("c", "c2", 5),
        ];
        let opens_on: Vec<_> = (0..4)
            .map(|off| {
                variants[rotation_order(&variants, off)[0]].surface.clone()
            })
            .collect();
        assert_eq!(
            opens_on,
            ["a", "b", "c", "a"],
            "each offset opens on the next FORM"
        );

        // The breadth-first guarantee survives the offset.
        let order = rotation_order(&variants, 1);
        let walk: Vec<_> = order
            .iter()
            .map(|&i| variants[i].surface.as_str())
            .collect();
        assert_eq!(
            walk,
            ["b", "c", "a", "c", "a"],
            "every form, then the second lines"
        );
    }

    #[test]
    fn relearning_a_lapsed_word_does_not_inflate_throughput() {
        // Anki-style relearning re-shows a word you pressed Again on, so one
        // word can be graded several times in a sitting. Counting each grade
        // would make failing MORE improve your apparent pace — which then
        // shortens `t_alt` and reshuffles urgency. Throughput means distinct
        // words cleared per day.
        // NOTE: `rev()` rebases onto EPOCH itself — this offset must stay raw.
        let day = 95 * DAY_MS;
        let once = vec![rev("ir", "to go", Direction::Comprehension, 3, day)];
        let relearned = vec![
            rev("ir", "to go", Direction::Comprehension, 1, day),
            rev("ir", "to go", Direction::Comprehension, 1, day + 60_000),
            rev("ir", "to go", Direction::Comprehension, 3, day + 300_000),
        ];

        let a = Deck::fold("es", &[], &once, w(), identity)
            .measured_throughput_per_day(EPOCH + 95 * DAY_MS, 14)
            .expect("history exists");
        let b = Deck::fold("es", &[], &relearned, w(), identity)
            .measured_throughput_per_day(EPOCH + 95 * DAY_MS, 14)
            .expect("history exists");
        assert_eq!(a, b, "three grades of one word is still one word cleared");
    }

    #[test]
    fn a_same_session_repeat_barely_moves_stability() {
        // Why storing the repeat is safe. FSRS-4.5's stability_increase carries
        // an `exp(w10·(1−r)) − 1` factor, and minutes after a review r ≈
        // 0.9996, so that factor is ~0 and SInc ≈ 1. NOT exactly 1 — r is not
        // exactly 1 and the difficulty update feeds back in — so three extra
        // grades move stability by about a third of a percent. Small enough
        // that a relearning loop cannot inflate memory strength, but worth
        // pinning as a bound rather than claiming a zero the maths does not
        // deliver.
        let day = 95 * DAY_MS;
        let base = vec![rev("ir", "to go", Direction::Comprehension, 3, day)];
        let mut repeated = base.clone();
        for i in 1..=3 {
            repeated.push(rev(
                "ir",
                "to go",
                Direction::Comprehension,
                3,
                day + i * 120_000,
            ));
        }

        let stability_of = |reviews: &[ReviewEvent]| {
            let deck = Deck::fold("es", &[], reviews, w(), identity);
            deck.cards[&("ir".to_string(), Direction::Comprehension)]
                .senses
                .values()
                .next()
                .expect("a sense")
                .stability
        };
        let one = stability_of(&base);
        let many = stability_of(&repeated);
        let drift = (many - one).abs() / one;
        assert!(
            drift < 0.01,
            "three extra same-session grades moved stability {one} → {many} \
                 ({:.2}%)",
            drift * 100.0
        );
    }

    #[test]
    fn histogram_bins_cover_all_candidates() {
        let mut encounters = Vec::new();
        for i in 0..8 {
            encounters.push(enc(
                &format!("w{i}"),
                EncounterContext::Glossed,
                Some(&format!("g{i}")),
                (i as i64 + 1) * DAY_MS,
            ));
        }
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let (backlog, bins) = histogram(
            &deck,
            Direction::Comprehension,
            EPOCH + 40 * DAY_MS,
            20.0,
            4,
            |_| false,
        );
        assert_eq!(bins.len(), 4);
        assert_eq!(bins.iter().map(|b| b.count).sum::<u64>(), 8);
        assert!(backlog > 0);
    }

    // ---- simulation helpers (SV-30) ---------------------------------------

    #[test]
    fn expected_review_first_grade_blends_the_initial_states() {
        // Encounter-seeded card (reviews == 0): a real first review REPLACES
        // the seeded guess with the grade's initial state, so the expected
        // version must blend the Good and Again initial states by r — not run
        // the seasoned-card update.
        let at = EPOCH + 10 * DAY_MS;
        let mut s = PairState::seeded_at(EPOCH, w().passive_seed_stability);
        let r = retrievability(&s, at);
        apply_expected_review(&mut s, at);
        let want_s =
            r * initial_stability(3) + (1.0 - r) * initial_stability(1);
        let want_d =
            r * initial_difficulty(3) + (1.0 - r) * initial_difficulty(1);
        assert!((s.stability - want_s).abs() < 1e-9, "got {}", s.stability);
        assert!((s.difficulty - want_d).abs() < 1e-9, "got {}", s.difficulty);
        assert_eq!(s.anchor_ms, at);
        assert_eq!(s.reviews, 1);
    }

    #[test]
    fn expected_review_sits_between_again_and_good_outcomes() {
        let at = EPOCH + 30 * DAY_MS;
        let base = PairState {
            stability: 10.0,
            difficulty: 5.0,
            anchor_ms: EPOCH,
            reviews: 2,
        };
        let mut expected = base;
        apply_expected_review(&mut expected, at);
        let mut good = base;
        good.apply_review(3, at);
        let mut again = base;
        again.apply_review(1, at);
        assert!(
            expected.stability > again.stability,
            "{} vs {}",
            expected.stability,
            again.stability
        );
        assert!(
            expected.stability < good.stability,
            "{} vs {}",
            expected.stability,
            good.stability
        );
        // Again pushes difficulty up, Good reverts it slightly down; the
        // expectation lands strictly between.
        assert!(expected.difficulty > good.difficulty);
        assert!(expected.difficulty < again.difficulty);
        assert_eq!(expected.anchor_ms, at);
        assert_eq!(expected.reviews, 3);
    }

    #[test]
    fn watch_exposure_seeds_unknown_lemmas_in_both_directions() {
        let mut deck = Deck::default();
        apply_watch_exposure(&mut deck, "nube", EPOCH, &w());
        for dir in [Direction::Comprehension, Direction::Production] {
            let cards = deck
                .cards
                .get(&("nube".to_string(), dir))
                .expect("card seeded");
            assert!(cards.senses.contains_key(UNKNOWN_SENSE));
            assert_eq!(cards.exposure.get(UNKNOWN_SENSE), Some(&1));
        }
    }

    #[test]
    fn watch_exposure_matches_the_folds_bare_path() {
        // A deck built by fold from one bare encounter and one produced by
        // apply_watch_exposure must agree exactly — same seeding, same update
        // rule — or the simulation drifts from what real watching would do.
        let encounters =
            vec![enc("nube", EncounterContext::Bare, None, DAY_MS)];
        let folded = Deck::fold("es", &encounters, &[], w(), identity);
        let mut manual = Deck::default();
        apply_watch_exposure(&mut manual, "nube", EPOCH + DAY_MS, &w());
        for dir in [Direction::Comprehension, Direction::Production] {
            let f =
                folded.cards[&("nube".to_string(), dir)].senses[UNKNOWN_SENSE];
            let m =
                manual.cards[&("nube".to_string(), dir)].senses[UNKNOWN_SENSE];
            assert_eq!(f, m, "direction {dir:?}");
        }
    }

    #[test]
    fn watch_exposure_same_instant_repeats_do_not_stack() {
        let mut deck = Deck::default();
        let at = EPOCH + DAY_MS;
        apply_watch_exposure(&mut deck, "nube", at, &w());
        let s0 = deck.cards[&("nube".to_string(), Direction::Comprehension)]
            .senses[UNKNOWN_SENSE];
        apply_watch_exposure(&mut deck, "nube", at, &w());
        let s1 = deck.cards[&("nube".to_string(), Direction::Comprehension)]
            .senses[UNKNOWN_SENSE];
        assert_eq!(s0, s1, "same-instant bare repeat must be a no-op on state");
    }

    #[test]
    fn recall_probability_matches_proficiency_map() {
        let encounters = vec![
            enc("nube", EncounterContext::Glossed, Some("cloud"), DAY_MS),
            enc("nube", EncounterContext::Bare, None, 2 * DAY_MS),
            enc("sol", EncounterContext::Bare, None, DAY_MS),
        ];
        let deck = Deck::fold("es", &encounters, &[], w(), identity);
        let now = EPOCH + 5 * DAY_MS;
        let map = proficiency_map(&deck, now);
        for lemma in ["nube", "sol"] {
            let got = recall_probability(&deck, lemma, now);
            assert!(
                (got - map[lemma]).abs() < 1e-12,
                "{lemma}: {got} vs {}",
                map[lemma]
            );
        }
        assert_eq!(recall_probability(&deck, "nunca_vista", now), 0.0);
    }

    // ---- wire format ------------------------------------------------------

    #[test]
    fn review_event_serde_matches_db_strings() {
        let r = ReviewEvent::new(
            "es",
            "llevar",
            "to carry",
            Direction::Production,
            3,
        );
        let json = serde_json::to_string(&r).unwrap();
        assert!(json.contains(r#""direction":"production""#), "json: {json}");
        assert!(json.contains(r#""senseKey":"carry""#), "json: {json}");
        assert!(json.contains(r#""gloss":"to carry""#), "json: {json}");
        assert!(json.contains(r#""rating":3"#), "json: {json}");
        let back: ReviewEvent = serde_json::from_str(&json).unwrap();
        assert_eq!(back, r);
        for d in [Direction::Comprehension, Direction::Production] {
            assert_eq!(Direction::parse(d.as_str()), Some(d));
        }
    }

    // ---- SV-23: the exploration slice --------------------------------------

    /// A deck of `n` words, each met once, `days_ago` days before `now`.
    fn deck_of(n: usize, now: i64) -> Deck {
        let encs: Vec<TokenEncounter> = (0..n)
            .flat_map(|i| {
                // Two encounters so every card has real state, spaced so the
                // urgency ranking has something to order by.
                [
                    enc(
                        &format!("w{i}"),
                        EncounterContext::Bare,
                        None,
                        (i as i64 % 20) * DAY_MS,
                    ),
                    enc(
                        &format!("w{i}"),
                        EncounterContext::Glossed,
                        Some("meaning"),
                        (i as i64 % 20) * DAY_MS + DAY_MS,
                    ),
                ]
            })
            .collect();
        let _ = now;
        Deck::fold("es", &encs, &[], DepthWeights::ANCHORED, identity)
    }

    #[test]
    fn the_exploration_slice_is_about_a_tenth_of_the_session() {
        let now = EPOCH + 60 * DAY_MS;
        let deck = deck_of(400, now);
        let session = session(
            &deck,
            Direction::Comprehension,
            20,
            now,
            20.0,
            7,
            0.10,
            |_| false,
        );

        assert_eq!(session.len(), 20);
        let explored = session.iter().filter(|c| c.exploration).count();
        assert_eq!(explored, 2, "10% of 20");
        assert!(session.iter().take(18).all(|c| !c.exploration));
    }

    #[test]
    fn exploration_picks_are_not_the_urgent_ones() {
        // The whole point: these must be words urgency ranking would NOT have
        // surfaced. If the slice merely re-drew from the top of the ranking it
        // would carry the same selection bias it exists to remove.
        let now = EPOCH + 60 * DAY_MS;
        let deck = deck_of(400, now);
        let ranked = session(
            &deck,
            Direction::Comprehension,
            400,
            now,
            20.0,
            7,
            0.0,
            |_| false,
        );
        let top: std::collections::HashSet<&str> =
            ranked.iter().take(18).map(|c| c.lemma.as_str()).collect();

        let session = session(
            &deck,
            Direction::Comprehension,
            20,
            now,
            20.0,
            7,
            0.10,
            |_| false,
        );
        let picks: Vec<&SessionCard> =
            session.iter().filter(|c| c.exploration).collect();
        assert!(!picks.is_empty());
        assert!(
            picks.iter().all(|c| !top.contains(c.lemma.as_str())),
            "exploration drew from the urgency head: {:?}",
            picks.iter().map(|c| &c.lemma).collect::<Vec<_>>()
        );
    }

    #[test]
    fn the_flag_on_a_card_matches_the_membership_rule() {
        // Selection and the flag must not drift: the flag is what gets
        // recorded on the rating, so if it disagreed with which cards were
        // actually withheld from urgency, the stored provenance would be a
        // lie about how the card was chosen.
        let now = EPOCH + 60 * DAY_MS;
        let deck = deck_of(400, now);
        let session = session(
            &deck,
            Direction::Comprehension,
            20,
            now,
            20.0,
            7,
            0.10,
            |_| false,
        );

        for card in &session {
            assert_eq!(
                card.exploration,
                is_exploration_pick(7, &card.lemma, 0.10),
                "{} disagrees with the recomputed membership",
                card.lemma
            );
        }
    }

    #[test]
    fn the_exploration_hash_is_stable_and_roughly_uniform() {
        // Pinned literals so a change to the hash is deliberate rather than
        // accidental. Provenance is stored now, so editing it no longer
        // corrupts history — but it would still silently change who gets
        // sampled, which is worth a failing test rather than a surprise.
        assert!(is_exploration_pick(7, "w0", 0.10));
        assert!(is_exploration_pick(7, "w14", 0.10));
        assert!(!is_exploration_pick(7, "w1", 0.10));
        assert!(!is_exploration_pick(0, "casa", 0.10));

        let hits = (0..10_000)
            .filter(|i| is_exploration_pick(99, &format!("w{i}"), 0.10))
            .count();
        assert!(
            (900..1_100).contains(&hits),
            "expected ~1000 of 10000, got {hits}"
        );

        // Different days (the seed carries the epoch-day) re-partition.
        let a: Vec<bool> = (0..200)
            .map(|i| is_exploration_pick(1, &format!("w{i}"), 0.1))
            .collect();
        let b: Vec<bool> = (0..200)
            .map(|i| is_exploration_pick(2, &format!("w{i}"), 0.1))
            .collect();
        assert_ne!(a, b);
    }

    #[test]
    fn a_zero_share_reproduces_pure_urgency_selection() {
        // The simulation and the urgency histogram pass 0.0 and must be
        // completely unaffected by this feature.
        let now = EPOCH + 60 * DAY_MS;
        let deck = deck_of(200, now);
        let session = session(
            &deck,
            Direction::Comprehension,
            20,
            now,
            20.0,
            3,
            0.0,
            |_| false,
        );
        assert_eq!(session.len(), 20);
        assert!(session.iter().all(|c| !c.exploration));
        // Ranking is monotone in urgency (the vicinity shuffle only reorders
        // within ±5% of the cutoff, which cannot reach the head).
        assert!(session[0].urgency >= session[19].urgency);
    }

    // ---- SV-23: the bare split + the training seam -------------------------

    fn enc_from(surface: &str, source: &str, at: i64) -> TokenEncounter {
        let mut e = enc(surface, EncounterContext::Bare, None, at);
        e.source = Some(source.to_string());
        e
    }

    #[test]
    fn bare_for_source_routes_every_chat_modality() {
        let w = DepthWeights::ANCHORED;
        // The contract most likely to regress invisibly: a typo in a source
        // string silently reclassifies an encounter to `bare_read`.
        assert_eq!(w.bare_for_source(Some("chat:read:scene-1")), w.chat_read);
        assert_eq!(w.bare_for_source(Some("chat:heard:scene-1")), w.chat_heard);
        assert_eq!(
            w.bare_for_source(Some("chat:spoken:scene-1")),
            w.chat_spoken
        );
        assert_eq!(w.bare_for_source(Some("chat:echo:scene-1")), w.chat_echo);

        // An unrecognised modality still reads as a chat encounter, not as a
        // subtitle — reading is the one that cannot be wrong here.
        assert_eq!(w.bare_for_source(Some("chat:bogus:x")), w.chat_read);
        assert_eq!(w.bare_for_source(Some("chat")), w.chat_read);

        // Everything that routed before SV-10 still routes the same way.
        assert_eq!(
            w.bare_for_source(Some("ambient:com.apple.Music")),
            w.bare_heard
        );
        assert_eq!(
            w.bare_for_source(Some("episode:Show/Ep1:line:3")),
            w.bare_relisten
        );
        assert_eq!(w.bare_for_source(Some("watch:netflix:1200")), w.bare_read);
        assert_eq!(w.bare_for_source(None), w.bare_read);
    }

    #[test]
    fn unaided_production_outweighs_copying_a_visible_word() {
        // The echo hazard, priced: the app feeds the learner its target words,
        // so repeating a visible one must not earn what recalling it does.
        let w = DepthWeights::ANCHORED;
        assert!(w.chat_spoken > w.chat_read, "producing beats reading");
        assert!(
            w.chat_echo < w.chat_read,
            "copying is shallower than reading"
        );
        assert!(
            w.chat_spoken < 1.0,
            "nobody asked and nobody marked it right"
        );
    }

    #[test]
    fn a_scene_line_moves_stability_more_when_produced_than_when_echoed() {
        // The weights are only real if the fold uses them.
        //
        // Two encounters, a month apart. The FIRST only seeds the card at
        // `passive_seed_stability` whatever its weight (SV-23's finding: for
        // most passively-met cards the stability never leaves that seed), so
        // the weights are indistinguishable until a second encounter lands on
        // an existing card with retrievability below 1.
        let spoken = Deck::fold(
            "es",
            &[
                enc_from("maleta", "chat:spoken:s1", 0),
                enc_from("maleta", "chat:spoken:s1", 30 * DAY_MS),
            ],
            &[],
            DepthWeights::ANCHORED,
            identity,
        );
        let echoed = Deck::fold(
            "es",
            &[
                enc_from("maleta", "chat:echo:s1", 0),
                enc_from("maleta", "chat:echo:s1", 30 * DAY_MS),
            ],
            &[],
            DepthWeights::ANCHORED,
            identity,
        );
        let s = |d: &Deck| {
            d.cards[&("maleta".to_string(), Direction::Comprehension)]
                .senses
                .values()
                .next()
                .unwrap()
                .stability
        };
        assert!(s(&spoken) > s(&echoed), "{} !> {}", s(&spoken), s(&echoed));
    }

    #[test]
    fn generated_scene_lines_never_become_flashcard_example_sentences() {
        // A model's improvisation is not the same evidence as a line the
        // learner met in the wild, and example sentences are a
        // quality-sensitive surface.
        let deck = Deck::fold(
            "es",
            &[
                enc_from("maleta", "chat:read:s1", 0),
                enc_from("maleta", "watch:netflix:1200", DAY_MS),
            ],
            &[],
            DepthWeights::ANCHORED,
            identity,
        );
        let refs = deck
            .encountered_as
            .get("maleta")
            .expect("the wild line is kept");
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].source.as_deref(), Some("watch:netflix:1200"));

        // But the exposure itself still counts — it was real contact.
        assert!(deck
            .cards
            .contains_key(&("maleta".to_string(), Direction::Comprehension)));
    }

    #[test]
    fn bare_weight_routes_on_source_prefix() {
        let mut w = DepthWeights::ANCHORED;
        w.bare_read = 0.11;
        w.bare_heard = 0.22;
        w.bare_relisten = 0.33;

        assert_eq!(w.bare_for_source(Some("watch:ep7:line:12")), 0.11);
        assert_eq!(w.bare_for_source(Some("ambient:Spotify")), 0.22);
        assert_eq!(w.bare_for_source(Some("episode:abc123")), 0.33);
        // Unknown and missing provenance fall back to the on-screen reading
        // case, which is the one the hand-set number was reasoned about.
        assert_eq!(w.bare_for_source(Some("something-new:x")), 0.11);
        assert_eq!(w.bare_for_source(None), 0.11);
        assert_eq!(w.bare_for_source(Some("watch")), 0.11);
    }

    #[test]
    fn split_bare_weights_reach_the_fold_and_move_stability_apart() {
        // Same word, same instant, different provenance: a heard encounter
        // worth 10x a read one must leave a strictly stronger card.
        let mut w = DepthWeights::ANCHORED;
        w.bare_read = 0.02;
        w.bare_heard = 0.90;

        let stability_after = |source: &str| {
            let encs = vec![
                enc_from("hablar", source, 0),
                enc_from("hablar", source, 20 * DAY_MS),
            ];
            Deck::fold("es", &encs, &[], w, identity).cards
                [&("hablar".into(), Direction::Comprehension)]
                .senses[UNKNOWN_SENSE]
                .stability
        };

        let read = stability_after("watch:ep1:line:3");
        let heard = stability_after("ambient:Spotify");
        assert!(
            heard > read * 1.5,
            "heard {heard} should outgrow read {read} when its weight is 45x"
        );
    }

    #[test]
    fn review_audio_has_its_own_weight_not_the_bare_one() {
        let mut w = DepthWeights::ANCHORED;
        w.bare_read = 0.0;
        w.bare_heard = 0.0;
        w.bare_relisten = 0.0;
        w.review_audio = 0.9;

        let mut played = enc("hablar", EncounterContext::ReviewAudio, None, 0);
        played.source = Some("review:session".into());
        let mut later = played.clone();
        later.id = uuid::Uuid::new_v4().to_string();
        later.occurred_at_ms = EPOCH + 20 * DAY_MS;

        let deck = Deck::fold("es", &[played, later], &[], w, identity);
        let state = deck.cards[&("hablar".into(), Direction::Comprehension)]
            .senses[UNKNOWN_SENSE];
        assert!(
            state.stability > initial_stability(1) * 1.2,
            "review_audio must reinforce on its own weight, got {}",
            state.stability
        );
    }

    #[test]
    fn a_cards_own_audio_prompt_does_not_reinforce_it_before_its_grade() {
        // The reviewer reads the word aloud ~4 s before the user rates. That
        // playback is the QUESTION, not a study event, and must not move the
        // card's anchor into the prediction for that same rating.
        let mut audio = enc(
            "hablar",
            EncounterContext::ReviewAudio,
            None,
            10 * DAY_MS - 4_000,
        );
        audio.source = Some("review:session".into());
        let encs = vec![
            enc("hablar", EncounterContext::Bare, None, 0),
            enc("hablar", EncounterContext::Bare, None, 2 * DAY_MS),
            audio,
        ];
        let revs = vec![rev(
            "hablar",
            "to speak",
            Direction::Comprehension,
            1,
            10 * DAY_MS,
        )];

        let with_prompt = Deck::fold_with_observations(
            "es",
            &encs,
            &revs,
            DepthWeights::ANCHORED,
            identity,
        )
        .1;
        // The control: the identical log with the playback never recorded.
        let without = Deck::fold_with_observations(
            "es",
            &encs[..2],
            &revs,
            DepthWeights::ANCHORED,
            identity,
        )
        .1;

        assert_eq!(
            with_prompt[0].predicted_r, without[0].predicted_r,
            "a card's own prompt audio must not change the prediction for that \
                 rating"
        );
        // And sanity: the prediction is a real decayed one, not ~1.0.
        let r = with_prompt[0].predicted_r.unwrap();
        assert!(r < 0.7, "expected 8 days of decay, got {r}");
        assert!(with_prompt[0].elapsed_days.unwrap() > 7.0);
    }

    #[test]
    fn audio_played_outside_a_review_is_still_real_listening_exposure() {
        // Only playbacks tied to a rating are dropped. A replay the user asks
        // for on its own is exposure and must keep counting.
        let mut lone =
            enc("hablar", EncounterContext::ReviewAudio, None, 5 * DAY_MS);
        lone.source = Some("review:session".into());
        let encs = vec![enc("hablar", EncounterContext::Bare, None, 0), lone];
        // The rating is a fortnight later — far outside the prompt window.
        let revs = vec![rev(
            "hablar",
            "to speak",
            Direction::Comprehension,
            1,
            19 * DAY_MS,
        )];

        let with_replay = Deck::fold_with_observations(
            "es",
            &encs,
            &revs,
            DepthWeights::ANCHORED,
            identity,
        )
        .1;
        let without = Deck::fold_with_observations(
            "es",
            &encs[..1],
            &revs,
            DepthWeights::ANCHORED,
            identity,
        )
        .1;

        assert!(
            with_replay[0].elapsed_days.unwrap()
                < without[0].elapsed_days.unwrap(),
            "the day-5 playback should still have moved the anchor: {:?} vs \
                 {:?}",
            with_replay[0].elapsed_days,
            without[0].elapsed_days
        );
        assert!(
            with_replay[0].predicted_r.unwrap()
                > without[0].predicted_r.unwrap()
        );
    }

    #[test]
    fn observations_are_recorded_before_the_rating_is_applied() {
        // The anti-leakage test. Two identical histories differing ONLY in the
        // grade given: the recorded prediction must be identical, because the
        // model cannot have known the answer when it made it.
        let history = |rating: u8| {
            let encs = vec![
                enc("hablar", EncounterContext::Glossed, Some("to speak"), 0),
                enc(
                    "hablar",
                    EncounterContext::Glossed,
                    Some("to speak"),
                    3 * DAY_MS,
                ),
            ];
            let revs = vec![rev(
                "hablar",
                "to speak",
                Direction::Comprehension,
                rating,
                10 * DAY_MS,
            )];
            let (_, obs) = Deck::fold_with_observations(
                "es",
                &encs,
                &revs,
                DepthWeights::ANCHORED,
                identity,
            );
            obs
        };

        let failed = history(1);
        let easy = history(4);
        assert_eq!(failed.len(), 1);
        assert_eq!(easy.len(), 1);
        assert_eq!(
            failed[0].predicted_r, easy[0].predicted_r,
            "the prediction must not depend on the grade it is predicting"
        );
        assert!(!failed[0].recalled && easy[0].recalled);
        assert_eq!(failed[0].prior_reviews, 0, "first rating of this card");
    }

    #[test]
    fn a_review_with_no_prior_history_has_no_prediction() {
        // R = 1.0 by construction, not by inference: `seed_for` anchors at
        // now, so nothing has decayed. These rows must be excluded from a fit,
        // and `None` is how the trainer is told.
        let revs =
            vec![rev("hablar", "to speak", Direction::Comprehension, 1, 0)];
        let (_, obs) = Deck::fold_with_observations(
            "es",
            &[],
            &revs,
            DepthWeights::ANCHORED,
            identity,
        );
        assert_eq!(obs.len(), 1);
        assert_eq!(obs[0].predicted_r, None);

        // With history, the prediction exists and has actually decayed.
        let encs = vec![enc("hablar", EncounterContext::Bare, None, 0)];
        let revs = vec![rev(
            "hablar",
            "to speak",
            Direction::Comprehension,
            1,
            9 * DAY_MS,
        )];
        let (_, obs) = Deck::fold_with_observations(
            "es",
            &encs,
            &revs,
            DepthWeights::ANCHORED,
            identity,
        );
        let r = obs[0].predicted_r.expect("prior state exists");
        assert!(r > 0.0 && r < 1.0, "expected a decayed prediction, got {r}");
    }

    #[test]
    fn fold_and_fold_with_observations_agree_on_the_deck() {
        // One replay, not two. If these ever diverge, the trainer is fitting a
        // model the product does not ship.
        let encs = vec![
            enc_from("hablar", "ambient:Spotify", 0),
            enc(
                "hablar",
                EncounterContext::Glossed,
                Some("to speak"),
                2 * DAY_MS,
            ),
            enc_from("hablar", "watch:ep1:line:9", 5 * DAY_MS),
        ];
        let revs = vec![
            rev(
                "hablar",
                "to speak",
                Direction::Comprehension,
                3,
                9 * DAY_MS,
            ),
            rev("hablar", "to speak", Direction::Production, 1, 20 * DAY_MS),
        ];
        let w = DepthWeights::ANCHORED;
        let plain = Deck::fold("es", &encs, &revs, w, identity);
        let (with_obs, obs) =
            Deck::fold_with_observations("es", &encs, &revs, w, identity);

        for dir in [Direction::Comprehension, Direction::Production] {
            let a = &plain.cards[&("hablar".into(), dir)].senses;
            let b = &with_obs.cards[&("hablar".into(), dir)].senses;
            assert_eq!(a, b, "{dir:?} states must match");
        }
        assert_eq!(obs.len(), 2);
        // The production card was cross-reinforced by the comprehension rating
        // at day 9, but `touch` does not increment `reviews` — so its own first
        // rating still reports zero prior GRADED reviews. That distinction is
        // what makes `prior_reviews == 0` mean "state built purely from
        // implicit evidence", which is what the trainer relies on.
        assert_eq!(
            obs[1].prior_reviews, 0,
            "a cross-direction touch is not a rating"
        );
        assert!(
            obs[1].predicted_r.is_some(),
            "the cross touch still left state to predict from"
        );
    }

    // ---- SV-23: the weight vector ------------------------------------------

    #[test]
    fn shipped_weights_differ_from_anchored_only_where_a_fit_was_adopted() {
        // The shipped JSON is the ACTIVE vector, and this test is the speed
        // bump that makes every adoption visible in review: adding a fitted
        // parameter REQUIRES editing this list, so a weight can never move
        // without someone writing down that it moved.
        //
        // Adopted 2026-08-01 (SV-23): `passiveSeedStability` 0.4872 → 0.02.
        // ANCHORED's value was `initial_stability(1)` — the model asserting
        // that hearing a word once leaves it as strong as failing a review of
        // it. See `data/depth_weights.json` for the evidence and for why 0.02
        // rather than the optimizer's boundary value.
        const ADOPTED: [&str; 1] = ["passiveSeedStability"];

        let active = DepthWeights::default().to_array();
        let anchored = DepthWeights::ANCHORED.to_array();
        for (i, name) in DepthWeights::NAMES.iter().enumerate() {
            if ADOPTED.contains(name) {
                assert_ne!(
                    active[i], anchored[i],
                    "{name} is listed as adopted but still equals ANCHORED"
                );
            } else {
                assert_eq!(
                    active[i], anchored[i],
                    "{name} moved without being listed in ADOPTED"
                );
            }
        }
        assert_eq!(DepthWeights::default().passive_seed_stability, 0.02);
    }

    #[test]
    fn a_partial_weights_file_falls_back_to_anchored() {
        let partial: DepthWeights =
            serde_json::from_str(r#"{"glossed": 0.03}"#).unwrap();
        assert_eq!(partial.glossed, 0.03);
        assert_eq!(partial.bare_read, DepthWeights::ANCHORED.bare_read);
        assert_eq!(
            partial.hover_difficulty_step,
            DepthWeights::ANCHORED.hover_difficulty_step
        );
    }

    #[test]
    fn weight_array_round_trips_in_a_stable_order() {
        let w = DepthWeights::ANCHORED;
        assert_eq!(DepthWeights::from_array(w.to_array()), w);
        assert_eq!(DepthWeights::NAMES.len(), DEPTH_WEIGHT_COUNT);
        assert_eq!(DepthWeights::BOUNDS.len(), DEPTH_WEIGHT_COUNT);
        // Every anchored value must sit inside its own fit bounds, or the
        // optimizer cannot even start from where we are.
        for (i, v) in w.to_array().iter().enumerate() {
            let (lo, hi) = DepthWeights::BOUNDS[i];
            assert!(
                *v >= lo && *v <= hi,
                "{} = {v} outside [{lo}, {hi}]",
                DepthWeights::NAMES[i]
            );
        }
        // NAMES must be the serde field names, so a report and a JSON file
        // never disagree about which number is which.
        let json = serde_json::to_value(w).unwrap();
        for name in DepthWeights::NAMES {
            assert!(
                json.get(name).is_some(),
                "missing field {name} in serde output"
            );
        }
    }
}

#[cfg(test)]
mod delta_fold_tests {
    use super::*;
    use crate::encounter::TokenEncounter;

    const EPOCH: i64 = EARLIEST_PLAUSIBLE_MS;

    /// The SHIPPED weights, like the sibling test module — never a copy, which
    /// drifts silently the moment the defaults change.
    fn w() -> DepthWeights {
        DepthWeights::default()
    }

    fn enc_at(
        surface: &str,
        ctx: EncounterContext,
        gloss: Option<&str>,
        at: i64,
    ) -> TokenEncounter {
        let mut e = TokenEncounter::new("es", surface, None);
        e.encounter_context = ctx;
        e.gloss = gloss.map(|g| g.to_string());
        e.occurred_at_ms = EPOCH + at;
        e
    }

    fn rev_at(
        lemma: &str,
        gloss: &str,
        dir: Direction,
        rating: u8,
        at: i64,
    ) -> ReviewEvent {
        let mut r = ReviewEvent::new("es", lemma, gloss, dir, rating);
        r.occurred_at_ms = EPOCH + at;
        r
    }

    fn lemma_of(e: &TokenEncounter) -> Option<String> {
        Some(e.surface.to_lowercase())
    }

    const DAY: i64 = 86_400_000;

    /// A realistic mixed history: several words, several depths, and graded
    /// reviews interleaved with passive exposure.
    fn history() -> (Vec<TokenEncounter>, Vec<ReviewEvent>) {
        let encounters = vec![
            enc_at("saber", EncounterContext::Bare, None, DAY),
            enc_at("nube", EncounterContext::Glossed, Some("cloud"), 2 * DAY),
            enc_at(
                "saber",
                EncounterContext::Glossed,
                Some("to know"),
                3 * DAY,
            ),
            enc_at("pañuelo", EncounterContext::Bare, None, 4 * DAY),
            enc_at(
                "nube",
                EncounterContext::HoverGlossed,
                Some("cloud"),
                5 * DAY,
            ),
            enc_at("saber", EncounterContext::Bare, None, 6 * DAY),
        ];
        let reviews = vec![
            rev_at("nube", "cloud", Direction::Comprehension, 3, 4 * DAY),
            rev_at("saber", "to know", Direction::Comprehension, 2, 5 * DAY),
        ];
        (encounters, reviews)
    }

    /// The property the whole delta path rests on: folding a prefix and then
    /// applying the tail must land in EXACTLY the state a single full fold
    /// reaches. If this drifts, cached decks quietly disagree with freshly
    /// folded ones and every downstream number is suspect.
    #[test]
    fn a_delta_fold_equals_a_full_fold_when_events_arrive_in_order() {
        let (encounters, reviews) = history();
        let now = EPOCH + 7 * DAY;

        let full = Deck::fold("es", &encounters, &reviews, w(), lemma_of);

        // Split at day 4: encounters 0..=3 and the first review land first.
        let mut delta =
            Deck::fold("es", &encounters[..4], &reviews[..1], w(), lemma_of);
        delta.fold_more("es", &encounters[4..], &reviews[1..], w(), lemma_of);

        assert_eq!(
            proficiency_map(&delta, now),
            proficiency_map(&full, now),
            "delta-folded proficiency must match a full fold"
        );
        assert_eq!(
            known_lemmas(&delta, Direction::Comprehension),
            known_lemmas(&full, Direction::Comprehension),
            "delta-folded maturity must match a full fold"
        );
    }

    /// The form/line bookkeeping has to survive the delta path too, and it is
    /// the part most easily broken by an "efficient" rewrite: both caps are
    /// re-applied after EVERY event precisely so that a restored deck plus a
    /// tail lands where a full fold lands. Batching the trim to the end of a
    /// fold would pass a full-fold test and silently diverge here.
    #[test]
    fn a_delta_fold_keeps_the_same_forms_and_lines_as_a_full_fold() {
        // Enough forms and lines to push past both caps, so the split lands
        // in the middle of trimming rather than before it starts.
        let mut encounters = Vec::new();
        let mut at = 0;
        for round in 0..4 {
            for form in ["mía", "mío", "mías", "míos"] {
                at += DAY;
                let mut e = enc_at("mío", EncounterContext::Bare, None, at);
                e.surface = form.into();
                e.source = Some(format!("episode:Show/Ep{round}:line:{form}"));
                encounters.push(e);
            }
        }
        let posesivo = |_: &TokenEncounter| Some("mío".to_string());

        let full = Deck::fold("es", &encounters, &[], w(), posesivo);
        assert_eq!(
            full.encountered_as["mío"].len(),
            MAX_FORM_REFS,
            "the caps did bite"
        );

        for split in 0..=encounters.len() {
            let mut delta =
                Deck::fold("es", &encounters[..split], &[], w(), posesivo);
            delta.fold_more("es", &encounters[split..], &[], w(), posesivo);
            assert_eq!(
                delta.encountered_as, full.encountered_as,
                "encountered_as diverged when split at {split}"
            );
        }
    }

    /// Splitting anywhere must work, not just at the one boundary a single
    /// example happens to pick.
    #[test]
    fn a_delta_fold_equals_a_full_fold_at_every_split_point() {
        let (encounters, reviews) = history();
        let now = EPOCH + 7 * DAY;
        let full = proficiency_map(
            &Deck::fold("es", &encounters, &reviews, w(), lemma_of),
            now,
        );

        for split in 0..=encounters.len() {
            // Keep reviews on the same time side as the encounter split so the
            // combined stream stays monotonic — the delta path's precondition.
            let cut = EPOCH + (split as i64) * DAY;
            let (early, late): (Vec<_>, Vec<_>) = reviews
                .iter()
                .cloned()
                .partition(|r| r.occurred_at_ms < cut);

            let mut delta =
                Deck::fold("es", &encounters[..split], &early, w(), lemma_of);
            delta.fold_more("es", &encounters[split..], &late, w(), lemma_of);

            assert_eq!(
                proficiency_map(&delta, now),
                full,
                "split at {split} diverged from a full fold"
            );
        }
    }

    /// The precondition made visible: applied OUT of order, a delta fold does
    /// NOT match. This is why the cache must detect a backdated arrival and
    /// rebuild instead — an Anki seed import or an offline device catching up
    /// produces exactly this shape.
    #[test]
    fn an_out_of_order_delta_diverges_which_is_why_the_cache_rebuilds() {
        let (encounters, reviews) = history();
        let now = EPOCH + 7 * DAY;
        let full = Deck::fold("es", &encounters, &reviews, w(), lemma_of);

        // Apply the LATER half first, then the earlier half — a backdated
        // batch.
        let mut backwards =
            Deck::fold("es", &encounters[4..], &reviews[1..], w(), lemma_of);
        backwards.fold_more(
            "es",
            &encounters[..4],
            &reviews[..1],
            w(),
            lemma_of,
        );

        assert_ne!(
            proficiency_map(&backwards, now),
            proficiency_map(&full, now),
            "if this ever passes, the ordering guard is no longer load-bearing \
             and the delta path's precondition should be revisited"
        );
    }
}

/// SV-26: bucket-ENTRY instants, and the equivalence that lets them replace
/// prefix folds.
///
/// The gains row used to answer "what moved since T?" by replaying the whole
/// log at T and diffing two bucket maps — one full-history fetch per window,
/// the most expensive thing the Words tab did (22.8s of a ~25s response on the
/// founder's deck). Recording WHEN a lemma entered its bucket answers the same
/// question by comparison, for any window rather than four hardcoded ones.
///
/// The load-bearing test here is
/// [`entry_instants_agree_with_replaying_the_prefix`]: it runs the OLD
/// algorithm alongside the new one and demands the same numbers. Everything
/// else pins a specific behaviour that test would only catch in aggregate.
#[cfg(test)]
mod bucket_entry_tests {
    use super::*;
    use crate::encounter::{LearningAction, TokenEncounter};
    use crate::vocab::{aggregate_into, buckets_over, Bucket, LemmaAgg};

    const EPOCH: i64 = EARLIEST_PLAUSIBLE_MS;
    const DAY: i64 = 86_400_000;

    fn enc(
        surface: &str,
        ctx: EncounterContext,
        gloss: Option<&str>,
        at: i64,
    ) -> TokenEncounter {
        let mut e = TokenEncounter::new("es", surface, None);
        e.encounter_context = ctx;
        e.gloss = gloss.map(str::to_string);
        e.occurred_at_ms = EPOCH + at;
        e
    }

    fn rev(lemma: &str, gloss: &str, rating: u8, at: i64) -> ReviewEvent {
        let mut r = ReviewEvent::new(
            "es",
            lemma,
            gloss,
            Direction::Comprehension,
            rating,
        );
        r.occurred_at_ms = EPOCH + at;
        r
    }

    fn act(mut a: LearningAction, at: i64) -> LearningAction {
        a.occurred_at_ms = EPOCH + at;
        a
    }

    fn lemma_of(e: &TokenEncounter) -> Option<String> {
        Some(e.surface.to_lowercase())
    }

    fn fold(
        encs: &[TokenEncounter],
        acts: &[LearningAction],
        revs: &[ReviewEvent],
    ) -> (Deck, HashMap<String, LemmaAgg>) {
        let deck =
            Deck::fold("es", encs, revs, DepthWeights::default(), lemma_of);
        let mut aggs = HashMap::new();
        aggregate_into(&mut aggs, "es", encs, acts, lemma_of);
        (deck, aggs)
    }

    /// The OLD gains algorithm, verbatim in shape: the full bucket rule
    /// replayed over the prefix of the log that existed at `at_ms`.
    fn buckets_at(
        at_ms: i64,
        encs: &[TokenEncounter],
        acts: &[LearningAction],
        revs: &[ReviewEvent],
    ) -> HashMap<String, Bucket> {
        let encs_before: Vec<_> = encs
            .iter()
            .filter(|e| e.occurred_at_ms < at_ms)
            .cloned()
            .collect();
        let acts_before: Vec<_> = acts
            .iter()
            .filter(|a| a.occurred_at_ms < at_ms)
            .cloned()
            .collect();
        let revs_before: Vec<_> = revs
            .iter()
            .filter(|r| r.occurred_at_ms < at_ms)
            .cloned()
            .collect();
        let mut out = buckets_over("es", &encs_before, &acts_before, lemma_of);
        let deck = Deck::fold(
            "es",
            &encs_before,
            &revs_before,
            DepthWeights::default(),
            lemma_of,
        );
        let mature = known_lemmas(&deck, Direction::Comprehension);
        for (lemma, bucket) in out.iter_mut() {
            if *bucket != Bucket::Known && mature.contains(lemma) {
                *bucket = Bucket::Known;
            }
        }
        out
    }

    /// `(known, word_box, new)` gained since `from_ms`, the OLD way.
    fn gains_by_replay(
        from_ms: i64,
        encs: &[TokenEncounter],
        acts: &[LearningAction],
        revs: &[ReviewEvent],
    ) -> (u32, u32, u32) {
        let (deck, aggs) = fold(encs, acts, revs);
        let mut now_buckets = crate::vocab::buckets_from_aggs(&aggs);
        for lemma in known_lemmas(&deck, Direction::Comprehension) {
            now_buckets.insert(lemma, Bucket::Known);
        }
        let before = buckets_at(from_ms, encs, acts, revs);
        let mut out = (0, 0, 0);
        for (lemma, bucket) in &now_buckets {
            if before.get(lemma) == Some(bucket) {
                continue;
            }
            match bucket {
                Bucket::Known => out.0 += 1,
                Bucket::WordBox => out.1 += 1,
                Bucket::New => out.2 += 1,
            }
        }
        out
    }

    /// `(known, word_box, new)` gained since `from_ms`, the NEW way.
    fn gains_by_entry(
        from_ms: i64,
        encs: &[TokenEncounter],
        acts: &[LearningAction],
        revs: &[ReviewEvent],
    ) -> (u32, u32, u32) {
        let (deck, aggs) = fold(encs, acts, revs);
        let mut out = (0, 0, 0);
        for standing in bucket_standings(&deck, &aggs).values() {
            if !standing.entered_since(from_ms) {
                continue;
            }
            match standing.bucket {
                Bucket::Known => out.0 += 1,
                Bucket::WordBox => out.1 += 1,
                Bucket::New => out.2 += 1,
            }
        }
        out
    }

    /// A history exercising every road into every bucket: passive exposure
    /// (New → WordBox), an explicit mark (→ Known), an Anki seed, and reviews
    /// spaced far enough apart to cross the maturity line.
    #[allow(clippy::type_complexity)]
    fn history() -> (Vec<TokenEncounter>, Vec<LearningAction>, Vec<ReviewEvent>)
    {
        let encounters = vec![
            // "perro": met twice, long ago — settled in the word box and
            // has not moved since. The case membership counting gets wrong.
            enc("perro", EncounterContext::Bare, None, 10 * DAY),
            enc("perro", EncounterContext::Bare, None, 11 * DAY),
            // "nube": met once at 100d (New), again at 190d (WordBox).
            enc("nube", EncounterContext::Bare, None, 100 * DAY),
            enc("nube", EncounterContext::Glossed, Some("cloud"), 190 * DAY),
            // "gato": reviewed into maturity, never marked.
            enc("gato", EncounterContext::Glossed, Some("cat"), 20 * DAY),
            // "pañuelo": met once recently and left there.
            enc("pañuelo", EncounterContext::Bare, None, 185 * DAY),
            // "saber": marked known long after being met.
            enc("saber", EncounterContext::Bare, None, 30 * DAY),
        ];
        let actions = vec![
            act(LearningAction::marked_known("es", "saber"), 150 * DAY),
            act(
                LearningAction::anki_seed("es", "libro", 60, "core"),
                170 * DAY,
            ),
            act(LearningAction::flagged("es", "nube", None), 195 * DAY),
        ];
        let reviews = vec![
            rev("gato", "cat", 4, 40 * DAY),
            rev("gato", "cat", 4, 70 * DAY),
            rev("gato", "cat", 4, 120 * DAY),
        ];
        (encounters, actions, reviews)
    }

    /// **The migration's whole justification.** Entry instants must answer the
    /// gains question exactly as replaying the prefix did — at every window,
    /// not one convenient one.
    #[test]
    fn entry_instants_agree_with_replaying_the_prefix() {
        let (encs, acts, revs) = history();
        // Every window from "just now" out past the whole history, so no
        // single lucky cutoff can carry the test.
        for days in [
            0, 1, 3, 5, 8, 15, 21, 30, 45, 60, 90, 120, 150, 180, 200, 365,
        ] {
            let from = EPOCH + 200 * DAY - days * DAY;
            assert_eq!(
                gains_by_entry(from, &encs, &acts, &revs),
                gains_by_replay(from, &encs, &acts, &revs),
                "the {days}-day window must agree with a prefix replay"
            );
        }
    }

    /// The same equivalence, for a history with NO reviews at all — the
    /// vocab-only path, which is most users most of the time.
    #[test]
    fn entry_instants_agree_with_the_prefix_replay_without_any_reviews() {
        let (encs, acts, _) = history();
        for days in [1, 7, 30, 90, 365] {
            let from = EPOCH + 200 * DAY - days * DAY;
            assert_eq!(
                gains_by_entry(from, &encs, &acts, &[]),
                gains_by_replay(from, &encs, &acts, &[]),
                "the {days}-day window must agree with a prefix replay"
            );
        }
    }

    /// A word that settled long ago must never read as progress, however wide
    /// the window — the "congratulated for standing still" bug.
    #[test]
    fn a_word_that_has_not_moved_is_never_a_gain() {
        let (encs, acts, revs) = history();
        let (deck, aggs) = fold(&encs, &acts, &revs);
        let standings = bucket_standings(&deck, &aggs);

        let perro = standings.get("perro").expect("perro is tracked");
        assert_eq!(perro.bucket, Bucket::WordBox, "met twice, never marked");
        assert_eq!(
            perro.entered_at_ms,
            Some(EPOCH + 11 * DAY),
            "it entered the box on its SECOND exposure, not its most recent"
        );
        assert!(
            !perro.entered_since(EPOCH + 20 * DAY),
            "settled 9 days before the cutoff"
        );
    }

    /// A repeat exposure of a word already in the box must not reset its
    /// entry — otherwise every re-watch would re-report the same word as
    /// newly learned, forever.
    #[test]
    fn a_repeat_exposure_does_not_reset_the_entry() {
        let encs = vec![
            enc("perro", EncounterContext::Bare, None, DAY),
            enc("perro", EncounterContext::Bare, None, 2 * DAY),
            enc("perro", EncounterContext::Bare, None, 90 * DAY),
        ];
        let (deck, aggs) = fold(&encs, &[], &[]);

        let standings = bucket_standings(&deck, &aggs);
        assert_eq!(
            standings["perro"].entered_at_ms,
            Some(EPOCH + 2 * DAY),
            "the third exposure changes nothing — it was already in the box"
        );
    }

    /// Entering a bucket is counted ONCE, as the bucket the word is in now.
    #[test]
    fn a_word_that_moved_on_counts_only_in_its_current_bucket() {
        let encs = vec![
            enc("nube", EncounterContext::Bare, None, 100 * DAY),
            enc("nube", EncounterContext::Bare, None, 190 * DAY),
        ];
        let (deck, aggs) = fold(&encs, &[], &[]);
        let standings = bucket_standings(&deck, &aggs);

        assert_eq!(standings["nube"].bucket, Bucket::WordBox);
        assert_eq!(standings["nube"].entered_at_ms, Some(EPOCH + 190 * DAY));
        // A 30-day window from day 200 catches the move to WordBox, and does
        // NOT also credit the New it left behind.
        assert_eq!(
            gains_by_entry(EPOCH + 170 * DAY, &encs, &[], &[]),
            (0, 1, 0),
            "one word moved, into one bucket"
        );
    }

    /// Maturity is the OTHER road into Known, and it must be timestamped by
    /// the review that crossed the line — not by the word's first review.
    #[test]
    fn maturity_is_timestamped_by_the_review_that_crossed_the_line() {
        let encs = vec![enc(
            "gato",
            EncounterContext::Glossed,
            Some("cat"),
            20 * DAY,
        )];
        let revs = vec![
            rev("gato", "cat", 4, 40 * DAY),
            rev("gato", "cat", 4, 70 * DAY),
            rev("gato", "cat", 4, 120 * DAY),
        ];
        let (deck, aggs) = fold(&encs, &[], &revs);

        let (mature, at) =
            deck.maturity_changed_at("gato").expect("gato matured");
        assert!(mature, "spaced successful reviews mature a word");
        assert!(
            at > EPOCH + 40 * DAY,
            "the FIRST review is ~13 days of stability, short of the 21-day \
             line — \
             maturity cannot be dated to it"
        );
        assert_eq!(
            bucket_standings(&deck, &aggs)["gato"].bucket,
            Bucket::Known
        );
        assert_eq!(
            bucket_standings(&deck, &aggs)["gato"].entered_at_ms,
            Some(at)
        );
    }

    /// An explicit mark dates Known to the mark, not to when the word was met.
    #[test]
    fn marking_a_word_known_dates_the_entry_to_the_mark() {
        let encs = vec![enc("saber", EncounterContext::Bare, None, 30 * DAY)];
        let acts =
            vec![act(LearningAction::marked_known("es", "saber"), 150 * DAY)];
        let (deck, aggs) = fold(&encs, &acts, &[]);

        let standings = bucket_standings(&deck, &aggs);
        assert_eq!(standings["saber"].bucket, Bucket::Known);
        assert_eq!(standings["saber"].entered_at_ms, Some(EPOCH + 150 * DAY));
        assert!(
            !standings["saber"].entered_since(EPOCH + 160 * DAY),
            "marked 10 days earlier"
        );
    }

    /// Dropping OUT of Known re-enters the vocab bucket at the moment of the
    /// drop, not whenever the word was last met. Without this, a lapse would
    /// silently vanish from every gains row.
    #[test]
    fn losing_maturity_re_enters_the_vocab_bucket_at_the_lapse() {
        let mut encs = vec![enc(
            "gato",
            EncounterContext::Glossed,
            Some("cat"),
            20 * DAY,
        )];
        // A second exposure so the vocab half says WordBox underneath.
        encs.push(enc("gato", EncounterContext::Bare, None, 21 * DAY));
        let mut revs = vec![
            rev("gato", "cat", 4, 40 * DAY),
            rev("gato", "cat", 4, 70 * DAY),
            rev("gato", "cat", 4, 120 * DAY),
        ];
        let (deck, _) = fold(&encs, &[], &revs);
        assert!(
            deck.maturity_changed_at("gato").expect("matured").0,
            "precondition"
        );

        // Now fail it, hard, twice — a lapse drops stability under the line.
        revs.push(rev("gato", "cat", 1, 150 * DAY));
        revs.push(rev("gato", "cat", 1, 151 * DAY));
        let (deck, aggs) = fold(&encs, &[], &revs);

        let (mature, at) = deck
            .maturity_changed_at("gato")
            .expect("has a maturity history");
        assert!(!mature, "two Agains must drop a word out of maturity");
        let standings = bucket_standings(&deck, &aggs);
        assert_eq!(
            standings["gato"].bucket,
            Bucket::WordBox,
            "it falls back to vocab evidence"
        );
        assert_eq!(
            standings["gato"].entered_at_ms,
            Some(at),
            "it re-entered the box when it lapsed, not when it was last met on \
                 day 21"
        );
    }

    /// A word reviewed into maturity with no vocab evidence at all must still
    /// appear. `aggs` does not list it, so a naive join would lose a word the
    /// user demonstrably knows.
    #[test]
    fn a_word_known_only_from_reviews_still_has_a_standing() {
        let revs = vec![
            rev("libro", "book", 4, 40 * DAY),
            rev("libro", "book", 4, 70 * DAY),
            rev("libro", "book", 4, 120 * DAY),
        ];
        let (deck, aggs) = fold(&[], &[], &revs);
        assert!(
            !aggs.contains_key("libro"),
            "no encounters, no actions — no vocab evidence"
        );

        let standings = bucket_standings(&deck, &aggs);
        assert_eq!(standings["libro"].bucket, Bucket::Known);
        assert!(
            standings["libro"].entered_at_ms.is_some(),
            "and it is dated"
        );
    }

    /// The delta path must reach the same entry instants as a full fold, or a
    /// cached projection reports different progress than a rebuilt one.
    #[test]
    fn a_delta_fold_reaches_the_same_entry_instants() {
        let (encs, acts, revs) = history();
        let (full_deck, full_aggs) = fold(&encs, &acts, &revs);

        // Split mid-history, in order — the delta path's precondition.
        let split = EPOCH + 100 * DAY;
        let (e1, e2): (Vec<_>, Vec<_>) =
            encs.iter().cloned().partition(|e| e.occurred_at_ms < split);
        let (a1, a2): (Vec<_>, Vec<_>) =
            acts.iter().cloned().partition(|a| a.occurred_at_ms < split);
        let (r1, r2): (Vec<_>, Vec<_>) =
            revs.iter().cloned().partition(|r| r.occurred_at_ms < split);

        let (mut deck, mut aggs) = fold(&e1, &a1, &r1);
        deck.fold_more("es", &e2, &r2, DepthWeights::default(), lemma_of);
        aggregate_into(&mut aggs, "es", &e2, &a2, lemma_of);

        let delta = bucket_standings(&deck, &aggs);
        let full = bucket_standings(&full_deck, &full_aggs);
        assert_eq!(delta.len(), full.len(), "same lemmas");
        for (lemma, expected) in &full {
            assert_eq!(
                delta.get(lemma),
                Some(expected),
                "standing for {lemma}"
            );
        }
    }

    /// The combination rule, on its inputs alone — the cases a history-level
    /// test reaches only by accident.
    #[test]
    fn the_combination_rule_picks_the_right_edge() {
        // Mature only: Known, dated by maturity.
        assert_eq!(
            standing(Bucket::WordBox, Some(10), Some((true, 50))),
            BucketStanding {
                bucket: Bucket::Known,
                entered_at_ms: Some(50)
            }
        );
        // Both roads Known: the run began at whichever arrived first.
        assert_eq!(
            standing(Bucket::Known, Some(10), Some((true, 50))),
            BucketStanding {
                bucket: Bucket::Known,
                entered_at_ms: Some(10)
            }
        );
        assert_eq!(
            standing(Bucket::Known, Some(80), Some((true, 50))),
            BucketStanding {
                bucket: Bucket::Known,
                entered_at_ms: Some(50)
            }
        );
        // Lapsed out of maturity: the vocab bucket resumed at the later edge.
        assert_eq!(
            standing(Bucket::WordBox, Some(10), Some((false, 90))),
            BucketStanding {
                bucket: Bucket::WordBox,
                entered_at_ms: Some(90)
            }
        );
        // Never mature: the vocab half is the whole story.
        assert_eq!(
            standing(Bucket::New, Some(10), None),
            BucketStanding {
                bucket: Bucket::New,
                entered_at_ms: Some(10)
            }
        );
    }

    /// The guard's other half, and the reason `savi-cloud`'s delta path now
    /// checks ACTIONS for ordering too.
    ///
    /// Before entry instants, the vocab accumulators were pure max/min/count/
    /// set — genuinely order-free, so a backdated action could be folded in
    /// last with no consequence, and the guard deliberately exempted them.
    /// `bucket_since_ms` is a transition, and transitions are not order-free.
    ///
    /// This test asserts the DIVERGENCE. If it ever starts failing, the delta
    /// path could stop checking actions — but until then the exemption would
    /// silently misdate every word marked known by a catching-up device.
    #[test]
    fn a_backdated_action_folded_late_misdates_the_entry() {
        let early = act(LearningAction::marked_known("es", "saber"), 50 * DAY);
        let late = act(LearningAction::marked_known("es", "saber"), 200 * DAY);

        // In order: Known arrives on day 50 and never leaves.
        let mut full = HashMap::new();
        aggregate_into(
            &mut full,
            "es",
            &[],
            &[early.clone(), late.clone()],
            lemma_of,
        );
        assert_eq!(full["saber"].bucket_since_ms, Some(EPOCH + 50 * DAY));

        // Out of order: the day-50 mark applied AFTER the day-200 one moves no
        // max and so records no transition — leaving the entry dated 200.
        let mut delta = HashMap::new();
        aggregate_into(&mut delta, "es", &[], &[late], lemma_of);
        aggregate_into(&mut delta, "es", &[], &[early], lemma_of);

        assert_eq!(
            delta["saber"].bucket(),
            full["saber"].bucket(),
            "the BUCKET is order-free"
        );
        assert_ne!(
            delta["saber"].bucket_since_ms, full["saber"].bucket_since_ms,
            "if this ever passes, actions no longer need the delta path's \
                 ordering guard"
        );
    }

    /// A projection restored from rows written before entry tracking existed
    /// carries no instant. It must read as "entered long ago" — a gains row
    /// that INVENTS progress is worse than one that misses some.
    #[test]
    fn an_undated_standing_is_never_counted_as_a_gain() {
        let undated = BucketStanding {
            bucket: Bucket::Known,
            entered_at_ms: None,
        };
        assert!(
            !undated.entered_since(i64::MIN),
            "never a gain, at any window"
        );
    }
}

/// The meaning-presented discriminator: heard is not understood.
#[cfg(test)]
mod meaning_presented_tests {
    use super::*;

    const AT: i64 = 1_753_189_200_000;

    /// Bare exposure creates only the placeholder — no meaning was on screen,
    /// so none can have been presented.
    #[test]
    fn bare_exposure_presents_no_meaning() {
        let mut cards = LemmaCards::default();
        cards.touch(
            None,
            None,
            ImplicitEffect::Reinforce {
                weight: 0.05,
                full_anchor_reset: false,
                difficulty_step: 0.0,
                scale_by_retrievability: true,
            },
            AT,
            DepthWeights::ANCHORED.passive_seed_stability,
        );
        cards.touch(
            None,
            None,
            ImplicitEffect::Reinforce {
                weight: 0.05,
                full_anchor_reset: false,
                difficulty_step: 0.0,
                scale_by_retrievability: true,
            },
            AT + 60_000,
            DepthWeights::ANCHORED.passive_seed_stability,
        );

        assert!(
            !cards.meaning_presented(),
            "hearing a form twice taught the form, not the meaning"
        );
    }

    /// A glossed encounter carries its label — the moment form met meaning.
    #[test]
    fn a_glossed_encounter_presents_the_meaning() {
        let mut cards = LemmaCards::default();
        cards.touch(
            Some("church"),
            Some("church"),
            ImplicitEffect::Reinforce {
                weight: 0.2,
                full_anchor_reset: true,
                difficulty_step: 0.0,
                scale_by_retrievability: false,
            },
            AT,
            DepthWeights::ANCHORED.passive_seed_stability,
        );

        assert!(cards.meaning_presented());
    }

    /// A graded review is the strongest presentation of all.
    #[test]
    fn a_review_presents_the_meaning() {
        let mut cards = LemmaCards::default();
        cards.review(
            "church",
            "church",
            3,
            AT,
            DepthWeights::ANCHORED.passive_seed_stability,
        );

        assert!(cards.meaning_presented());
    }

    /// Bare exposure AFTER a real sense exists must not un-present it — the
    /// placeholder never reappears once a label has been seen.
    #[test]
    fn later_bare_exposure_does_not_unpresent() {
        let mut cards = LemmaCards::default();
        cards.touch(
            Some("church"),
            Some("church"),
            ImplicitEffect::Reinforce {
                weight: 0.2,
                full_anchor_reset: true,
                difficulty_step: 0.0,
                scale_by_retrievability: false,
            },
            AT,
            DepthWeights::ANCHORED.passive_seed_stability,
        );
        cards.touch(
            None,
            None,
            ImplicitEffect::Reinforce {
                weight: 0.05,
                full_anchor_reset: false,
                difficulty_step: 0.0,
                scale_by_retrievability: true,
            },
            AT + 60_000,
            DepthWeights::ANCHORED.passive_seed_stability,
        );

        assert!(cards.meaning_presented());
    }

    /// An empty gloss string IS the placeholder key — a blank label presented
    /// nothing, and must not count as a meaning.
    #[test]
    fn an_empty_label_presents_nothing() {
        let mut cards = LemmaCards::default();
        cards.touch(
            Some(""),
            Some(""),
            ImplicitEffect::Reinforce {
                weight: 0.2,
                full_anchor_reset: true,
                difficulty_step: 0.0,
                scale_by_retrievability: false,
            },
            AT,
            DepthWeights::ANCHORED.passive_seed_stability,
        );

        assert!(!cards.meaning_presented(), "a blank label is not a meaning");
    }
}

#[cfg(test)]
mod sentence_schedule_tests {
    use super::*;
    #[test]
    fn explicit_sentence_grades_adapt_without_word_exposure() {
        let first = grade_sentence(None, 3, 1_000);
        let due = due_at_ms(&first);
        let second = grade_sentence(Some(first), 3, due);
        assert!(second.stability > first.stability);
        assert_eq!(second.reviews, 2);
        let lapse = grade_sentence(Some(second), 1, due_at_ms(&second));
        assert!(lapse.stability < second.stability);
    }
}

/// Grade a sentence's independent retrieval history. This does not touch the
/// word deck or infer knowledge of any component word.
pub fn grade_sentence(
    previous: Option<PairState>,
    rating: u8,
    at_ms: i64,
) -> PairState {
    let mut state =
        previous.unwrap_or_else(|| PairState::seeded_at(at_ms, 0.1));
    state.apply_review(rating.clamp(1, 4), at_ms.max(state.anchor_ms));
    state
}
