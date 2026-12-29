use crate::encounter::EncounterContext;
use crate::event::now_ms;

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

    pub(super) fn sibling(&self) -> Direction {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PairKey {
    pub direction: Direction,
}

/// Full pair identity: lemma + sense + direction.
pub type CardKey = (String, String, Direction);
