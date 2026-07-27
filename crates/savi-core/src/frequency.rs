//! Spanish word-frequency order — the vendored rank list, and nothing else.
//!
//! ## Why this lives in savi-core
//!
//! It arrived (SV-22) as savi-cloud's private data for Nation-style coverage
//! bands, which is still its main consumer. It moved here in 0.25.0 because
//! the **lemmatizer needs it too**: the vendored form→lemma table maps 5,877
//! Spanish forms to more than one lemma, and frequency is the signal that
//! picks the right one (`analyzer::es`). Vendoring a second copy next to the
//! analyzer would let the two drift, and a lemmatizer disagreeing with the
//! band denominator is exactly the silent mismatch the bands were designed to
//! avoid — so there is one copy, here, and savi-cloud reads it from us.
//!
//! ## Ranks, not counts
//!
//! One surface form per line, most frequent first; a form's rank is its line
//! index. Counts were dropped upstream-side (see the attribution file) — every
//! consumer so far needs only the order.
//!
//! ## This is a list of SURFACE FORMS
//!
//! Not lemmas. `pasa` (a conjugation) outranks `pasar` (its infinitive),
//! because people write the conjugation more often. Any caller estimating how
//! common a *lemma* is must aggregate over that lemma's inflectional family
//! rather than look up the lemma string — `analyzer::es::family_rank` is the
//! worked example, and getting this backwards is precisely what made an early
//! draft of the disambiguator lemmatize `pasa` to the raisin.

use std::collections::HashMap;
use std::sync::OnceLock;

/// Upstream rank order, one surface form per line. CC BY-SA 4.0 — see
/// `data/FREQUENCY-ES-ATTRIBUTION.md`.
pub const ES_FREQUENCY: &str = include_str!("../data/frequency-es.txt");

/// How many entries the list holds. Callers that report coverage want this as
/// a denominator rather than assuming 20,000.
pub fn es_len() -> usize {
    es_ranks().len()
}

/// surface form → rank (0 = most frequent). `None` for anything off-list,
/// which is the common case: the list is the top ~20k of a subtitle corpus,
/// so a proper noun, a typo, or a genuinely rare word simply isn't in it.
pub fn es_rank(word: &str) -> Option<u32> {
    es_ranks().get(word).copied()
}

fn es_ranks() -> &'static HashMap<&'static str, u32> {
    static RANKS: OnceLock<HashMap<&'static str, u32>> = OnceLock::new();
    RANKS.get_or_init(|| {
        let mut map = HashMap::with_capacity(20_000);
        for (i, line) in ES_FREQUENCY.lines().enumerate() {
            let word = line.trim_start_matches('\u{feff}').trim_end_matches('\r').trim();
            if word.is_empty() {
                continue;
            }
            // First wins: a duplicated form keeps its best (earliest) rank.
            map.entry(word).or_insert(i as u32);
        }
        map
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_is_ordered_most_frequent_first() {
        // `de` and `que` top every Spanish subtitle corpus; if this ever fails
        // the vendored file was re-sorted and every rank-derived decision in
        // the codebase (bands, lemma disambiguation) silently changed meaning.
        let de = es_rank("de").expect("`de` must be in a Spanish frequency list");
        let casa = es_rank("casa").expect("`casa` must be in the top 20k");
        assert!(de < casa, "de ({de}) should outrank casa ({casa})");
        assert!(de < 20, "de should be in the top 20, was {de}");
    }

    #[test]
    fn off_list_words_have_no_rank() {
        assert_eq!(es_rank("zzzznotaword"), None);
        assert_eq!(es_rank(""), None);
    }

    #[test]
    fn the_list_is_the_expected_size() {
        let n = es_len();
        assert!((19_000..=20_000).contains(&n), "expected ~20k entries, got {n}");
    }

    #[test]
    fn surface_forms_can_outrank_their_own_infinitive() {
        // The property that makes `family_rank` necessary in the analyzer.
        // Documented as a test so a future re-vendoring that switches to a
        // lemma list makes the assumption fail loudly instead of quietly
        // changing how ambiguous forms resolve.
        let pasa = es_rank("pasa").expect("pasa");
        let pasar = es_rank("pasar").expect("pasar");
        assert!(pasa < pasar, "expected the conjugation to outrank the infinitive");
    }
}
