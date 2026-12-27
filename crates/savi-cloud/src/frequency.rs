//! Frequency bands — Nation-style lexical coverage (SV-22).
//!
//! "You know 640 of the 900 commonest content words" is the single most
//! roadmap-aligned number Savi can show (CLAUDE.md, roadmap stage 1:
//! frequency-based vocab prioritization per Nation's lexical coverage work).
//! Answering it needs a frequency-ordered vocabulary to measure against.
//!
//! ## Lemmatized at runtime, on purpose
//!
//! The shipped lists are rank ordered. Spanish, French and German contain
//! upstream surface forms; Japanese's source is already a lemma list. Every
//! entry is still filtered/reduced here by the *same* analyzer that lemmatizes
//! the user's encounters.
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

use savi_core::analyzer::{Analyzer, AnalyzerRegistry};

/// Words per band. Band 1 = ranks 1–1000, band 2 = 1001–2000, and so on.
pub const BAND_SIZE: usize = 1000;

/// The same list, exposed for the supersense coverage gate — that test needs
/// real vocabulary to measure against, and this is the realest we have.
#[cfg(test)]
pub(crate) const ES_FREQUENCY_FOR_TEST: &str =
    savi_core::frequency::ES_FREQUENCY;

/// The French list, for the French half of that same gate.
#[cfg(test)]
pub(crate) const FR_FREQUENCY_FOR_TEST: &str =
    savi_core::frequency::FR_FREQUENCY;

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

    /// Reduce a rank-ordered list to lemma → band.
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
            for token in analyzer.reportable_lemmas(word) {
                by_lemma.entry(token.lemma).or_insert(band);
                max_band = max_band.max(band);
            }
        }

        let mut band_sizes = vec![0u32; max_band as usize];
        for band in by_lemma.values() {
            band_sizes[(*band - 1) as usize] += 1;
        }
        Self {
            by_lemma,
            band_sizes,
        }
    }
}

/// Bands for `lang`, or `None` where no list is shipped.
///
/// Spanish, French, German and Japanese — the languages savi vendors a
/// frequency list for. `None` makes the distribution endpoint answer
/// 501 rather than an empty-but-confident chart for every other language.
///
/// Built once per language: the reduction lemmatizes ~20k lines through the
/// analyzer, which is far too expensive to repeat per request.
pub fn bands_for(
    lang: &str,
    analyzer: &dyn Analyzer,
) -> Option<&'static FrequencyBands> {
    static ES: OnceLock<FrequencyBands> = OnceLock::new();
    static FR: OnceLock<FrequencyBands> = OnceLock::new();
    static DE: OnceLock<FrequencyBands> = OnceLock::new();
    static JA: OnceLock<FrequencyBands> = OnceLock::new();
    let cell = match lang {
        "es" => &ES,
        "fr" => &FR,
        "de" => &DE,
        "ja" => &JA,
        _ => return None,
    };
    // The list and the analyzer must agree on the language, or the bands would
    // be built by lemmatizing (say) French words with the Spanish analyzer.
    debug_assert_eq!(
        analyzer.lang(),
        lang,
        "bands_for was handed the wrong analyzer"
    );
    let words = savi_core::frequency::list_for(lang)?;
    Some(cell.get_or_init(|| FrequencyBands::build(words, analyzer)))
}

/// Build every shipped band's table before the server accepts traffic.
/// Japanese reduction loads IPADIC and is CPU-heavy, so production calls this
/// from `spawn_blocking` rather than making the first user request pay for it
/// on a Tokio worker.
pub fn warm_all(analyzers: &AnalyzerRegistry) -> anyhow::Result<()> {
    for lang in ["es", "fr", "de", "ja"] {
        let analyzer = analyzers.get(lang).ok_or_else(|| {
            anyhow::anyhow!("frequency list has no {lang} analyzer")
        })?;
        bands_for(lang, analyzer.as_ref()).ok_or_else(|| {
            anyhow::anyhow!(
                "frequency bands unavailable for shipped language {lang}"
            )
        })?;
    }
    Ok(())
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
            assert!(
                h > casa,
                "hormonal ({h}) must be rarer than casa ({casa})"
            );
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
        assert!(
            first > 0 && (first as usize) < BAND_SIZE,
            "band 1 held {first} lemmas"
        );
        // Every banded lemma is counted exactly once.
        let total: u32 = bands.band_sizes().iter().sum();
        assert_eq!(total as usize, bands.by_lemma.len());
    }

    #[test]
    fn japanese_has_frequency_bands() {
        let registry = AnalyzerRegistry::new();
        let ja = registry.get("ja").expect("japanese analyzer");
        let bands = bands_for("ja", ja.as_ref()).expect("japanese bands");
        assert!(bands.band_count() > 0);
        assert_eq!(
            bands.band_of("人"),
            Some(1),
            "a common Japanese noun belongs in band 1"
        );
        assert!(
            bands.band_of("畜産").is_some_and(|band| band >= 9),
            "a rare Japanese noun must stay well below the common vocabulary"
        );
    }

    #[test]
    fn every_reportable_lemma_on_a_source_line_is_banded() {
        struct MultiLemma;
        impl Analyzer for MultiLemma {
            fn lang(&self) -> &'static str {
                "xx"
            }

            fn analyze(
                &self,
                text: &str,
            ) -> Vec<savi_core::analyzer::AnalyzedToken> {
                ["first", "second"]
                    .into_iter()
                    .map(|lemma| savi_core::analyzer::AnalyzedToken {
                        surface: text.to_string(),
                        lemma: lemma.to_string(),
                        pos: "content".to_string(),
                        pos_sub: "content".to_string(),
                        reading: None,
                    })
                    .collect()
            }
        }

        let bands = FrequencyBands::build("joined", &MultiLemma);
        assert_eq!(bands.band_of("first"), Some(1));
        assert_eq!(bands.band_of("second"), Some(1));
    }

    fn analyzer(lang: &str) -> std::sync::Arc<dyn Analyzer> {
        AnalyzerRegistry::new()
            .get(lang)
            .unwrap_or_else(|| panic!("{lang} analyzer"))
    }

    #[test]
    fn every_shipped_language_bands_like_spanish_does() {
        // Each new language must reproduce the three properties the Spanish
        // tests above pin, or its coverage chart is measuring something else:
        // common words land in early bands, inflections collapse onto their
        // lemma, and function words never enter a band at all.
        for (lang, common, inflected, base, stops) in [
            (
                "fr",
                "maison",
                "maisons",
                "maison",
                ["le", "de", "que", "et", "les"],
            ),
            (
                "de",
                "haus",
                "häuser",
                "haus",
                ["der", "die", "und", "nicht", "ist"],
            ),
            ("ja", "人", "行った", "行く", ["の", "に", "は", "を", "が"]),
        ] {
            let a = analyzer(lang);
            let bands = bands_for(lang, a.as_ref())
                .unwrap_or_else(|| panic!("{lang} bands"));

            let band = bands
                .band_of(common)
                .unwrap_or_else(|| panic!("{lang}: {common} banded"));
            assert!(
                band <= 3,
                "{lang}: {common} should be very common, got band {band}"
            );

            // The inflected form must reduce to the same key the base does —
            // the whole reason the list is lemmatized at runtime.
            let lemma = a
                .reportable_lemmas(inflected)
                .into_iter()
                .next()
                .unwrap_or_else(|| panic!("{lang}: {inflected} is reportable"))
                .lemma;
            assert_eq!(
                lemma, base,
                "{lang}: {inflected} must fold onto {base}"
            );
            let lemma_band = bands
                .band_of(&lemma)
                .unwrap_or_else(|| panic!("{lang}: {lemma} must be banded"));
            assert!(
                lemma_band <= 3,
                "{lang}: common lemma {lemma} landed in band {lemma_band}"
            );

            for stop in stops {
                assert_eq!(
                    bands.band_of(stop),
                    None,
                    "{lang}: {stop} must not be banded"
                );
            }

            // Filtering means band 1 is well under BAND_SIZE; reporting it as
            // "of 1000" would be a lie.
            let first = bands.band_sizes()[0];
            assert!(
                first > 0 && (first as usize) < BAND_SIZE,
                "{lang}: band 1 held {first} lemmas"
            );
        }
    }

    #[test]
    fn an_unshipped_language_has_no_bands() {
        assert!(bands_for("xx", analyzer("es").as_ref()).is_none());
    }

    #[test]
    fn every_shipped_language_can_be_warmed() {
        warm_all(&AnalyzerRegistry::new())
            .expect("all shipped band tables build");
    }

    #[test]
    fn each_language_is_memoized_separately() {
        // One `OnceLock` per language, so asking for French must not hand back
        // the Spanish reduction (or rebuild anything on every request).
        let es = bands_for("es", analyzer("es").as_ref()).unwrap();
        let fr = bands_for("fr", analyzer("fr").as_ref()).unwrap();
        assert!(
            !std::ptr::eq(es, fr),
            "languages must not share a band table"
        );
        assert!(std::ptr::eq(
            fr,
            bands_for("fr", analyzer("fr").as_ref()).unwrap()
        ));
    }

    #[test]
    fn building_is_memoized() {
        let a = bands_for("es", es().as_ref()).unwrap();
        let b = bands_for("es", es().as_ref()).unwrap();
        assert!(std::ptr::eq(a, b), "the 20k-line reduction must run once");
    }
}
