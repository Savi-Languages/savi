//! Frequency bands — Nation-style lexical coverage (SV-22).
//!
//! "You know 640 of the 900 commonest content words" is the single most
//! roadmap-aligned number Savi can show (CLAUDE.md, roadmap stage 1:
//! frequency-based vocab prioritization per Nation's lexical coverage work).
//! Answering it needs a frequency-ordered vocabulary to measure against.
//!
//! ## Lemmatized at runtime, on purpose
//!
//! The shipped list is upstream's **surface forms** in rank order. They are
//! reduced to lemmas here, lazily, by the *same* analyzer that lemmatizes the
//! user's encounters — rather than pre-reduced into a committed lemma file.
//!
//! That is what makes the two sides comparable by construction. A pre-built
//! map would be keyed by whatever the lemmatizer said on the day it was
//! generated, and every later improvement to the lemma dictionary would widen
//! a silent mismatch between the bands and the user's words. Here, improving
//! the dictionary re-derives the bands on the next boot.
//!
//! ## Bands are over REPORTABLE words only
//!
//! The analyzer drops function words, so `de`/`que`/`no` — the actual top of
//! any Spanish frequency list — never enter a band. Band 1 therefore holds far
//! fewer than 1000 lemmas, and that is correct: every coverage denominator in
//! Savi is over reportable tokens (see `docs/README.md`), so this one matches.
//! Band sizes are reported, never assumed.

use std::collections::HashMap;
use std::sync::OnceLock;

use savi_core::analyzer::Analyzer;

/// Words per band. Band 1 = ranks 1–1000, band 2 = 1001–2000, and so on.
pub const BAND_SIZE: usize = 1000;

/// Upstream rank order, one surface form per line.
///
/// Vendored in **savi-core** since 0.25.0, not here: the Spanish lemmatizer
/// needs the same ranks to resolve forms the dictionary maps to more than one
/// lemma. Two copies could drift, and a lemmatizer disagreeing with the band
/// denominator is the exact mismatch the runtime-lemmatization design (above)
/// exists to prevent. See `savi_core::frequency` and its attribution file.
const ES_FREQUENCY: &str = savi_core::frequency::ES_FREQUENCY;

/// The same list, exposed for the supersense coverage gate — that test needs
/// real vocabulary to measure against, and this is the realest we have.
#[cfg(test)]
pub(crate) const ES_FREQUENCY_FOR_TEST: &str = ES_FREQUENCY;

/// lemma → band (1-based). Built once per language, on first use.
pub struct FrequencyBands {
    by_lemma: HashMap<String, u32>,
    /// How many distinct lemmas landed in each band, 0-indexed by `band - 1`.
    /// The coverage DENOMINATOR — "known 640 of 872", not "of 1000".
    band_sizes: Vec<u32>,
}

impl FrequencyBands {
    /// The band a lemma falls in, or `None` when it is off-list (rarer than
    /// the shipped vocabulary reaches — a proper noun, a typo, or genuinely
    /// obscure).
    pub fn band_of(&self, lemma: &str) -> Option<u32> {
        self.by_lemma.get(lemma).copied()
    }

    /// Distinct lemmas in each band, band 1 first.
    pub fn band_sizes(&self) -> &[u32] {
        &self.band_sizes
    }

    pub fn band_count(&self) -> usize {
        self.band_sizes.len()
    }

    /// Reduce a rank-ordered surface list to lemma → band.
    ///
    /// A lemma keeps its BEST (lowest) band: "hablar" is as common as its
    /// commonest inflection, and taking a later rank would understate it.
    pub fn build(words: &str, analyzer: &dyn Analyzer) -> Self {
        let mut by_lemma: HashMap<String, u32> = HashMap::new();
        let mut max_band = 0u32;

        for (index, line) in words.lines().enumerate() {
            let word = line.trim();
            if word.is_empty() {
                continue;
            }
            let band = (index / BAND_SIZE) as u32 + 1;
            // Function words and other noise are filtered out here, by the
            // same policy that governs exposure counting.
            let Some(token) = analyzer.reportable_lemmas(word).into_iter().next() else {
                continue;
            };
            by_lemma.entry(token.lemma).or_insert(band);
            max_band = max_band.max(band);
        }

        let mut band_sizes = vec![0u32; max_band as usize];
        for band in by_lemma.values() {
            band_sizes[(*band - 1) as usize] += 1;
        }
        Self { by_lemma, band_sizes }
    }
}

static ES_BANDS: OnceLock<FrequencyBands> = OnceLock::new();

/// Bands for `lang`, or `None` where no list is shipped.
///
/// Spanish only for now. Japanese frequency by surface form is noisy — the
/// useful analogue there is JLPT level, which is a different data source and a
/// separate design question.
pub fn bands_for(lang: &str, analyzer: &dyn Analyzer) -> Option<&'static FrequencyBands> {
    match lang {
        "es" => Some(ES_BANDS.get_or_init(|| FrequencyBands::build(ES_FREQUENCY, analyzer))),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use savi_core::analyzer::AnalyzerRegistry;

    fn es() -> std::sync::Arc<dyn Analyzer> {
        AnalyzerRegistry::new().get("es").expect("spanish analyzer")
    }

    #[test]
    fn common_words_land_in_earlier_bands_than_rare_ones() {
        let bands = bands_for("es", es().as_ref()).unwrap();
        let casa = bands.band_of("casa").expect("casa is common");
        let hormonal = bands.band_of("hormonal");
        assert!(casa <= 3, "casa should be very common, got band {casa}");
        if let Some(h) = hormonal {
            assert!(h > casa, "hormonal ({h}) must be rarer than casa ({casa})");
        }
    }

    #[test]
    fn inflections_collapse_onto_their_lemma() {
        // The whole point of lemmatizing at runtime: the user's "hablé" and the
        // list's "habla" have to meet at the same key.
        let bands = bands_for("es", es().as_ref()).unwrap();
        assert!(bands.band_of("hablar").is_some(), "hablar must be banded");
    }

    #[test]
    fn a_lemma_keeps_its_best_band() {
        // A lemma reached at two ranks must take the earlier one, or a common
        // word would look rare because one of its inflections is.
        //
        // The lemma is discovered through the analyzer rather than assumed:
        // lemmatizing a bare word has no context to disambiguate with, so e.g.
        // "casa" reduces to the VERB "casar" rather than the noun. That
        // imprecision is inherent to banding a word list and is harmless here
        // (both sides of the comparison run the same reduction) — but a test
        // that hardcoded the noun would be asserting the wrong thing.
        let analyzer = es();
        let lemma = analyzer
            .reportable_lemmas("casa")
            .into_iter()
            .next()
            .expect("casa is reportable")
            .lemma;

        let words = "casa\n".to_string()
            + &"zzz\n".repeat(BAND_SIZE - 1) // pad out band 1
            + "casa\n"; // same word again, now in band 2
        let bands = FrequencyBands::build(&words, analyzer.as_ref());
        assert_eq!(bands.band_of(&lemma), Some(1));
    }

    #[test]
    fn function_words_never_enter_a_band() {
        // "de"/"que"/"no" top every Spanish frequency list and are exactly what
        // the reportable-token policy exists to drop.
        let bands = bands_for("es", es().as_ref()).unwrap();
        for stop in ["de", "que", "no", "la", "el"] {
            assert_eq!(bands.band_of(stop), None, "{stop} must not be banded");
        }
    }

    #[test]
    fn band_sizes_are_the_real_denominators() {
        let bands = bands_for("es", es().as_ref()).unwrap();
        assert!(bands.band_count() > 0);
        // Filtering means band 1 is well under BAND_SIZE — reporting it as
        // "of 1000" would be a lie.
        let first = bands.band_sizes()[0];
        assert!(first > 0 && (first as usize) < BAND_SIZE, "band 1 held {first} lemmas");
        // Every banded lemma is counted exactly once.
        let total: u32 = bands.band_sizes().iter().sum();
        assert_eq!(total as usize, bands.by_lemma.len());
    }

    #[test]
    fn an_unshipped_language_has_no_bands() {
        let registry = AnalyzerRegistry::new();
        if let Some(ja) = registry.get("ja") {
            assert!(bands_for("ja", ja.as_ref()).is_none());
        }
    }

    #[test]
    fn building_is_memoized() {
        let a = bands_for("es", es().as_ref()).unwrap();
        let b = bands_for("es", es().as_ref()).unwrap();
        assert!(std::ptr::eq(a, b), "the 20k-line reduction must run once");
    }
}
