//! Build an Anki card (front/back HTML) from a mined word + its sentence.
//!
//! Pure and dependency-light: the daemon projects its dictionary entries,
//! kanji breakdown, optional AI enrichment, furigana, and media filenames into
//! the small input types here, so this module compiles and unit-tests without
//! the `dict`/`ja` features or their datasets.
//!
//! The card is a *recognition* card modelled on Ondoku's: the subtitle line
//! (with the mined word highlighted) on the front; on the back the headword,
//! the captured screenshot + line audio, the kanji breakdown, and — when AI
//! enrichment is present — the rich sections (meaning, examples, similar,
//! opposites, note, in-context). With no enrichment it falls back to the plain
//! dictionary glosses. Every layer is additive: missing pieces render nothing.

mod render;

use render::{render_back, render_front};

/// One sense (meaning group) projected from a dictionary entry.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CardSense {
    pub pos: Vec<String>,
    pub glosses: Vec<String>,
}

/// A dictionary entry projected for the card.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CardEntry {
    pub kanji: Vec<String>,
    pub readings: Vec<String>,
    pub senses: Vec<CardSense>,
}

/// One kanji's breakdown for the card: KANJIDIC readings/meanings + RTK
/// keyword/components/mnemonic + example words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardKanji {
    pub ch: char,
    pub keyword: String,
    pub on: Vec<String>,
    pub kun: Vec<String>,
    pub meanings: Vec<String>,
    pub components: Vec<String>,
    /// The user's own RTK mnemonic.
    pub story: Option<String>,
    /// A second, community RTK mnemonic, shown alongside `story` when present.
    pub community_story: Option<String>,
    pub examples: Vec<CardKanjiExample>,
}

/// One example word containing the kanji.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardKanjiExample {
    pub word: String,
    pub reading: String,
}

/// One AI-generated example sentence.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
pub struct CardExample {
    #[serde(default)]
    pub jp: String,
    #[serde(default)]
    pub reading: String,
    #[serde(default)]
    pub en: String,
}

/// One related word (similar / opposite).
#[derive(
    Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
pub struct CardRelated {
    #[serde(default)]
    pub word: String,
    #[serde(default)]
    pub reading: String,
    #[serde(default)]
    pub meaning: String,
}

/// Optional AI enrichment (Lesson 2), mirroring Ondoku's card fields. Every
/// field is optional so a partial or absent enrichment still yields a valid
/// card. Serializable so the daemon can cache it on disk by content hash.
#[derive(
    Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize,
)]
pub struct CardEnrichment {
    /// Pitch-accent display string, e.g. "【LHHHHL】 (heiban)".
    #[serde(default)]
    pub pitch_display: Option<String>,
    /// 2-3 sentence explanation of the word incl. nuance + usage.
    #[serde(default)]
    pub core_meaning: Option<String>,
    /// Metaphorical / extended usage, if any.
    #[serde(default)]
    pub metaphorical: Option<String>,
    #[serde(default)]
    pub examples: Vec<CardExample>,
    #[serde(default)]
    pub similar: Vec<CardRelated>,
    #[serde(default)]
    pub opposites: Vec<CardRelated>,
    /// One interesting cultural/linguistic note.
    #[serde(default)]
    pub interesting: Option<String>,
    /// Natural-language translation of the whole sentence.
    #[serde(default)]
    pub sentence_translation: Option<String>,
    /// How the word is used *in this sentence* (vs the bare dictionary gloss).
    /// Pre-split field, kept for back-compat; superseded by `word_in_context`
    /// and rendered as its fallback so older cached enrichments still show.
    #[serde(default)]
    pub contextual_meaning: Option<String>,
    /// What the target word *functions to do* in this line — its role, nuance,
    /// and tone here, informed by the lines immediately before and after
    /// (word-in-context).
    #[serde(default)]
    pub word_in_context: Option<String>,
    /// What the speaker is *implying* by this line given the surrounding scene
    /// — the subtext, the implied (often omitted) subject, and who is speaking
    /// to whom (sentence-in-context).
    #[serde(default)]
    pub sentence_in_context: Option<String>,
}

impl CardEnrichment {
    /// Whether there's enough here to render the rich meaning sections (vs
    /// falling back to the plain dictionary glosses).
    fn has_rich_body(&self) -> bool {
        self.core_meaning.as_deref().is_some_and(|s| !s.is_empty())
            || !self.examples.is_empty()
            || !self.similar.is_empty()
            || !self.opposites.is_empty()
    }
}

/// One furigana token of the sentence's reading line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardFuriganaToken {
    pub text: String,
    /// Hiragana reading — `Some` only for kanji-bearing tokens.
    pub reading: Option<String>,
    /// True for the mined word, so it's highlighted in the reading line.
    pub is_target: bool,
}

/// Everything needed to render one card. Borrowed — the daemon owns the data.
pub struct CardInput<'a> {
    /// Headword (dictionary form / lemma) shown on the back.
    pub term: &'a str,
    /// The inflected surface to bold inside the sentence (falls back to
    /// `term`).
    pub surface: Option<&'a str>,
    pub reading: Option<&'a str>,
    /// The full subtitle line the word was mined from.
    pub sentence: &'a str,
    pub entries: &'a [CardEntry],
    pub kanji: &'a [CardKanji],
    /// The sentence tokenized for a furigana reading line (empty = no section).
    pub furigana: &'a [CardFuriganaToken],
    pub enrichment: Option<&'a CardEnrichment>,
    /// Anki media filename of the captured video frame (`<img>` on the back).
    pub image_filename: Option<&'a str>,
    /// Anki media filename of the clipped line audio (`[sound:]` on the back).
    pub audio_filename: Option<&'a str>,
}

/// A built card: the two Anki fields plus tags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub front: String,
    pub back: String,
    pub tags: Vec<String>,
}

/// Render `input` into front/back HTML. Never fails: missing pieces render
/// nothing.
pub fn build_card(input: &CardInput) -> Card {
    Card {
        front: render_front(input),
        back: render_back(input),
        tags: vec!["savi".to_string()],
    }
}

#[cfg(test)]
mod tests;
