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
//! offline (`scripts/build-supersenses.mjs`) and its output is committed.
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
/// file next to it.
const ES_SUPERSENSES: &str = include_str!("../data/supersense-es.tsv");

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
            let Some((lemma, sense)) = line.split_once('\t') else { continue };
            if lemma.is_empty() || sense.is_empty() {
                continue;
            }
            by_lemma.insert(lemma, sense);
        }
        Self { by_lemma }
    }
}

static ES: OnceLock<Supersenses> = OnceLock::new();

/// Domains for `lang`, or `None` where no map is shipped (everything but
/// Spanish so far — Japanese WordNet exists and is a separate import).
pub fn supersenses_for(lang: &str) -> Option<&'static Supersenses> {
    match lang {
        "es" => Some(ES.get_or_init(|| Supersenses::parse(ES_SUPERSENSES))),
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
    let bare = domain.split_once('.').map(|(_, rest)| rest).unwrap_or(domain);
    let mut chars = bare.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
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
            assert!(s.domain_of(lemma).is_some(), "{lemma} should have a domain");
        }
    }

    #[test]
    fn every_domain_is_a_real_wordnet_lexicographer_file() {
        // Guards against a malformed build artifact silently introducing
        // categories the UI has no label for.
        let s = supersenses_for("es").unwrap();
        for sense in s.by_lemma.values() {
            let (pos, _) = sense.split_once('.').expect("supersense must be <pos>.<name>");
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
                assert_ne!(label, meaningless, "{sense} renders as a bare WordNet filename");
            }
        }
    }

    #[test]
    fn supersense_coverage_is_high_enough_to_trust() {
        // THE test for this module. The map is a committed build artifact, so
        // unlike the frequency bands nothing forces OMW's lemma spelling and
        // our analyzer's lemma output to agree — the plan predicted a 10–20%
        // miss rate. Measure it against real vocabulary instead of guessing,
        // and fail if a chart built on it would be misleading.
        use savi_core::analyzer::AnalyzerRegistry;
        let analyzer = AnalyzerRegistry::new().get("es").expect("spanish analyzer");
        let s = supersenses_for("es").unwrap();
        let bands = crate::frequency::bands_for("es", analyzer.as_ref()).unwrap();

        // The commonest ~3000 content words: what a learner will actually have
        // met, and therefore what the chart is really drawn from.
        let mut checked = 0usize;
        let mut covered = 0usize;
        for line in crate::frequency::ES_FREQUENCY_FOR_TEST.lines().take(3000) {
            let Some(token) = analyzer.reportable_lemmas(line.trim()).into_iter().next() else {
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

        assert!(checked > 500, "expected a meaningful sample, got {checked}");
        let pct = (covered * 100) / checked;
        assert!(
            pct >= 70,
            "supersense coverage of common vocabulary is only {pct}% ({covered}/{checked}) — \
             a domain chart drawn from this would misrepresent what the user knows"
        );
    }
}
