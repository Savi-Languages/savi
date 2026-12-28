//! Semantic domains — WordNet supersenses (SV-22).
//!
//! Frequency bands answer "how much of the commonest vocabulary do you know";
//! this answers "*what kind* of vocabulary do you know" — 40-odd domains like
//! `noun.food`, `verb.motion`, `noun.person`, taken straight from WordNet's
//! lexicographer files rather than invented. Mature linguistics, no wheel
//! reinvented (the founder's instruction on the issue).
//!
//! ## A committed build artifact, unlike the frequency bands
//!
//! [`crate::frequency`] ships a raw word list and lemmatizes it at runtime,
//! because the analyzer is the thing that guarantees both sides use the same
//! keys. That trick isn't available here: the domain of a word is a *fact
//! about the word*, recoverable only from a 16 MB join of Spanish WordNet
//! against English WordNet's lexicographer assignments. So the join runs
//! offline (`scripts/data/build-supersenses.mjs`) and its output is committed.
//!
//! The cost of that choice is exactly the risk the frequency bands avoid:
//! OMW's lemma spelling and our analyzer's lemma output can disagree, and
//! nothing forces them to converge. `supersense_coverage_is_high_enough_to_
//! trust` measures it against real vocabulary rather than assuming.
//!
//! ## One domain per lemma
//!
//! A polysemous lemma belongs to several synsets and therefore several
//! domains. The builder keeps the most common, so the chart is a clean
//! partition instead of a lemma smeared across five slices. That is an
//! approximation, and a visible one — "banco" is both furniture and finance —
//! but a distribution over domains only reads if the parts sum to the whole.

use std::collections::HashMap;
use std::sync::OnceLock;

/// lemma → supersense, built offline. See the module docs and the attribution
/// file next to each.
const ES_SUPERSENSES: &str = include_str!("../data/supersense-es.tsv");
const FR_SUPERSENSES: &str = include_str!("../data/supersense-fr.tsv");

pub struct Supersenses {
    by_lemma: HashMap<&'static str, &'static str>,
}

impl Supersenses {
    /// The domain of a lemma, or `None` when WordNet doesn't cover it (a
    /// proper noun, a very new word, or a lemma spelled differently by our
    /// analyzer than by OMW).
    pub fn domain_of(&self, lemma: &str) -> Option<&'static str> {
        self.by_lemma.get(lemma).copied()
    }

    pub fn len(&self) -> usize {
        self.by_lemma.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_lemma.is_empty()
    }

    fn parse(tsv: &'static str) -> Self {
        let mut by_lemma = HashMap::new();
        for line in tsv.lines() {
            let Some((lemma, sense)) = line.split_once('\t') else {
                continue;
            };
            if lemma.is_empty() || sense.is_empty() {
                continue;
            }
            by_lemma.insert(lemma, sense);
        }
        Self { by_lemma }
    }
}

/// Domains for `lang`, or `None` where no map is shipped.
///
/// Spanish (MCR) and French (WOLF). Notably **not German**: it has no wordnet
/// in OMW's `.tab` distribution, and the one open German wordnet — OdeNet — is
/// WN-LMF XML keyed on the Interlingual Index rather than WordNet 3.0 synset
/// offsets, so it needs a different parser and a sourced ILI→PWN-3.0 mapping.
/// Japanese WordNet exists and is a separate import.
///
/// `None` is a supported answer all the way to the UI: the domains chart
/// renders only when the array is non-empty, so a language without a map
/// simply shows frequency bands and nothing else.
pub fn supersenses_for(lang: &str) -> Option<&'static Supersenses> {
    static ES: OnceLock<Supersenses> = OnceLock::new();
    static FR: OnceLock<Supersenses> = OnceLock::new();
    match lang {
        "es" => Some(ES.get_or_init(|| Supersenses::parse(ES_SUPERSENSES))),
        "fr" => Some(FR.get_or_init(|| Supersenses::parse(FR_SUPERSENSES))),
        _ => None,
    }
}

/// Prettify `noun.food` → `Food`, `verb.motion` → `Motion`. The POS prefix is
/// WordNet's filing system, not something a learner needs to see.
///
/// Three of the 45 names are catch-alls whose bare form says nothing to a
/// reader — `adj.all` would render as "All" — so they get real labels.
pub fn pretty(domain: &str) -> String {
    match domain {
        "adj.all" => return "Descriptive".to_string(),
        "adj.pert" => return "Relational".to_string(),
        "adj.ppl" => return "Participial".to_string(),
        "adv.all" => return "Manner".to_string(),
        // WordNet's unique beginners — the abstract roots of the noun
        // hierarchy ("entity", "thing").
        "noun.Tops" => return "General".to_string(),
        // One of the largest domains, and bare "Act" reads as the verb.
        "noun.act" => return "Actions".to_string(),
        _ => {}
    }
    let bare = domain
        .split_once('.')
        .map(|(_, rest)| rest)
        .unwrap_or(domain);
    let mut chars = bare.chars();
    match chars.next() {
        Some(first) => {
            first.to_uppercase().collect::<String>() + chars.as_str()
        }
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_words_land_in_recognisable_domains() {
        let s = supersenses_for("es").unwrap();
        assert_eq!(s.domain_of("queso"), Some("noun.food"));
        assert_eq!(s.domain_of("perro"), Some("noun.animal"));
        // A domain is assigned for these; which one depends on the majority
        // sense, so assert the shape rather than a specific file.
        for lemma in ["correr", "casa", "hablar"] {
            assert!(
                s.domain_of(lemma).is_some(),
                "{lemma} should have a domain"
            );
        }
    }

    #[test]
    fn every_domain_is_a_real_wordnet_lexicographer_file() {
        // Guards against a malformed build artifact silently introducing
        // categories the UI has no label for.
        let s = supersenses_for("es").unwrap();
        for sense in s.by_lemma.values() {
            let (pos, _) = sense
                .split_once('.')
                .expect("supersense must be <pos>.<name>");
            assert!(
                matches!(pos, "noun" | "verb" | "adj" | "adv"),
                "unexpected supersense {sense}"
            );
        }
    }

    #[test]
    fn unknown_and_unshipped_return_none() {
        let s = supersenses_for("es").unwrap();
        assert_eq!(s.domain_of("zzzznotaword"), None);
        assert_eq!(s.domain_of(""), None);
        assert!(supersenses_for("ja").is_none());
        assert!(supersenses_for("xx").is_none());
    }

    #[test]
    fn pretty_strips_the_pos_prefix() {
        assert_eq!(pretty("noun.food"), "Food");
        assert_eq!(pretty("verb.motion"), "Motion");
        assert_eq!(pretty("weird"), "Weird");
        assert_eq!(pretty(""), "");
    }

    #[test]
    fn the_catch_all_files_get_labels_a_reader_can_use() {
        // Stripping the prefix mechanically turns these into "All", "Pert" and
        // "Tops", which tell a learner nothing about their vocabulary.
        assert_eq!(pretty("adj.all"), "Descriptive");
        assert_eq!(pretty("adv.all"), "Manner");
        assert_eq!(pretty("noun.Tops"), "General");
        assert_eq!(pretty("adj.pert"), "Relational");
        assert_eq!(pretty("noun.act"), "Actions");
    }

    #[test]
    fn every_shipped_domain_has_a_readable_label() {
        // No domain may render as a bare WordNet filename.
        let s = supersenses_for("es").unwrap();
        let mut seen = std::collections::BTreeSet::new();
        for sense in s.by_lemma.values() {
            seen.insert(*sense);
        }
        for sense in seen {
            let label = pretty(sense);
            assert!(!label.is_empty(), "{sense} has no label");
            assert!(!label.contains('.'), "{sense} kept its prefix");
            // The real invariant isn't length — "Act" and "Body" are short
            // and perfectly clear. It's that none of WordNet's internal
            // catch-all names leaks through as a user-facing label.
            for meaningless in ["All", "Pert", "Ppl", "Tops"] {
                assert_ne!(
                    label, meaningless,
                    "{sense} renders as a bare WordNet filename"
                );
            }
        }
    }

    /// Measure how much of a language's common vocabulary the shipped map
    /// actually covers. Returns `(covered, checked)`.
    fn coverage(lang: &str, list: &str) -> (usize, usize) {
        use savi_core::analyzer::AnalyzerRegistry;
        let analyzer = AnalyzerRegistry::new().get(lang).expect("analyzer");
        let s = supersenses_for(lang).unwrap();
        let bands =
            crate::frequency::bands_for(lang, analyzer.as_ref()).unwrap();

        // The commonest ~3000 content words: what a learner will actually have
        // met, and therefore what the chart is really drawn from.
        let mut checked = 0usize;
        let mut covered = 0usize;
        for line in list.lines().take(3000) {
            let Some(token) =
                analyzer.reportable_lemmas(line.trim()).into_iter().next()
            else {
                continue;
            };
            if bands.band_of(&token.lemma).is_none() {
                continue;
            }
            checked += 1;
            if s.domain_of(&token.lemma).is_some() {
                covered += 1;
            }
        }
        (covered, checked)
    }

    #[test]
    fn supersense_coverage_is_high_enough_to_trust() {
        // THE test for this module. The maps are committed build artifacts, so
        // unlike the frequency bands nothing forces OMW's lemma spelling and
        // our analyzer's lemma output to agree — the plan predicted a 10–20%
        // miss rate. Measure it against real vocabulary instead of guessing,
        // and fail if a chart built on it would be misleading.
        //
        // Measured on the shipped files: Spanish 93%, French 90%. Each floor
        // sits a few points under its measurement, so a broken rebuild trips it
        // while ordinary drift does not.
        //
        // WOLF is the smaller wordnet — 35,022 lemmas against the MCR's 58,001
        // — but it is barely behind here, which is the expected shape: a
        // semi-automatically built wordnet still covers the *frequent* words
        // well, and this gate only ever looks at the commonest 3,000. Do not
        // read the two floors as a quality ranking of the maps overall.
        for (lang, list, floor) in [
            ("es", crate::frequency::ES_FREQUENCY_FOR_TEST, 88),
            ("fr", crate::frequency::FR_FREQUENCY_FOR_TEST, 85),
        ] {
            let (covered, checked) = coverage(lang, list);
            assert!(
                checked > 500,
                "{lang}: expected a meaningful sample, got {checked}"
            );
            let pct = (covered * 100) / checked;
            assert!(
                pct >= floor,
                "{lang}: supersense coverage of common vocabulary is only \
                 {pct}% \
                 ({covered}/{checked}) — a domain chart drawn from this would \
                 misrepresent what the user knows"
            );
        }
    }

    #[test]
    fn french_words_land_in_recognisable_domains() {
        let s = supersenses_for("fr").unwrap();
        assert_eq!(s.domain_of("pain"), Some("noun.food"));
        assert_eq!(s.domain_of("chien"), Some("noun.animal"));
        assert_eq!(s.domain_of("courir"), Some("verb.motion"));
        assert_eq!(s.domain_of("manger"), Some("verb.consumption"));
    }

    #[test]
    fn german_ships_no_map_and_that_is_deliberate() {
        // German has no wordnet in OMW's `.tab` distribution; OdeNet is WN-LMF
        // XML keyed on the ILI. `None` must stay a clean answer rather than
        // becoming an empty map, because an empty map would render as a chart
        // claiming the user's vocabulary has no domains at all.
        assert!(supersenses_for("de").is_none());
    }
}
