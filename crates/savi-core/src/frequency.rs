//! Per-language word-frequency order — the vendored rank lists, and nothing
//! else.
//!
//! ## Why this lives in savi-core
//!
//! It arrived (SV-22) as savi-cloud's private data for Nation-style coverage
//! bands, which is still its main consumer. It moved here in 0.25.0 because
//! the **lemmatizer needs it too**: the vendored form→lemma tables map
//! thousands of forms to more than one lemma (5,877 in Spanish alone), and
//! frequency is the signal that picks the right one (`analyzer::dict_backed`).
//! Vendoring a second copy next to the analyzer would let the two drift, and a
//! lemmatizer disagreeing with the band denominator is exactly the silent
//! mismatch the bands were designed to avoid — so there is one copy, here, and
//! savi-cloud reads it from us.
//!
//! ## Ranks, not counts
//!
//! One entry per line, most frequent first; an entry's rank is its line index.
//! Counts were dropped upstream-side (see the attribution files) — every
//! consumer so far needs only the order. Spanish, French and German entries are
//! surface forms. Japanese entries are already ChaSen dictionary-form lemmas.
//!
//! ## Spanish, French and German are lists of SURFACE FORMS
//!
//! Not lemmas. `pasa` (a conjugation) outranks `pasar` (its infinitive),
//! because people write the conjugation more often. Any caller estimating how
//! common a *lemma* is must aggregate over that lemma's inflectional family
//! rather than look up the lemma string — `analyzer::dict_backed::family_rank`
//! is the worked example, and getting this backwards is precisely what made an
//! early draft of the disambiguator lemmatize `pasa` to the raisin.
//!
//! ## Case conventions
//!
//! Upstream lowercases the alphabetic-language lists before counting. That
//! matters most for German, whose form→lemma table capitalizes every noun and
//! is therefore case-folded at load: both sides have to meet on the same keys,
//! or the disambiguator would score every German noun as off-list. Japanese
//! keeps the source's Japanese lemma spellings and is filtered through IPADIC
//! at runtime. See the per-language `data/FREQUENCY-*-ATTRIBUTION.md` files.

use std::collections::HashMap;
use std::sync::OnceLock;

/// Upstream rank order, one surface form per line. CC BY-SA 4.0 — see the
/// `data/FREQUENCY-*-ATTRIBUTION.md` file next to each.
pub const ES_FREQUENCY: &str = include_str!("../data/frequency-es.txt");
pub const FR_FREQUENCY: &str = include_str!("../data/frequency-fr.txt");
pub const DE_FREQUENCY: &str = include_str!("../data/frequency-de.txt");
pub const JA_FREQUENCY: &str = include_str!("../data/frequency-ja.txt");

/// The raw rank list for `lang`, or `None` where none is shipped.
///
/// Kept separate from [`rank`] because savi-cloud's band builder wants the
/// whole list to reduce through an analyzer, not individual lookups.
pub fn list_for(lang: &str) -> Option<&'static str> {
    match lang {
        "es" => Some(ES_FREQUENCY),
        "fr" => Some(FR_FREQUENCY),
        "de" => Some(DE_FREQUENCY),
        "ja" => Some(JA_FREQUENCY),
        _ => None,
    }
}

/// How many entries `lang`'s list holds; `None` where none is shipped. Callers
/// that report coverage want this as a denominator rather than assuming 20,000.
pub fn len(lang: &str) -> Option<usize> {
    ranks(lang).map(HashMap::len)
}

/// entry → rank (0 = most frequent). `None` for anything off-list, which
/// is the common case: each list is the top ~20k of a subtitle corpus, so a
/// proper noun, a typo, or a genuinely rare word simply isn't in it. Also
/// `None` for a language with no shipped list at all — callers that need to
/// tell those two apart should ask [`list_for`] first.
pub fn rank(lang: &str, word: &str) -> Option<u32> {
    ranks(lang)?.get(word).copied()
}

/// Built once per language, on first use — a 20k-line reduction that a
/// per-token disambiguator would otherwise repeat.
fn ranks(lang: &str) -> Option<&'static HashMap<&'static str, u32>> {
    static ES: OnceLock<HashMap<&'static str, u32>> = OnceLock::new();
    static FR: OnceLock<HashMap<&'static str, u32>> = OnceLock::new();
    static DE: OnceLock<HashMap<&'static str, u32>> = OnceLock::new();
    static JA: OnceLock<HashMap<&'static str, u32>> = OnceLock::new();
    let (cell, text) = match lang {
        "es" => (&ES, ES_FREQUENCY),
        "fr" => (&FR, FR_FREQUENCY),
        "de" => (&DE, DE_FREQUENCY),
        "ja" => (&JA, JA_FREQUENCY),
        _ => return None,
    };
    Some(cell.get_or_init(|| index(text)))
}

fn index(text: &'static str) -> HashMap<&'static str, u32> {
    let mut map = HashMap::with_capacity(20_000);
    for (i, line) in text.lines().enumerate() {
        let word = line
            .trim_start_matches('\u{feff}')
            .trim_end_matches('\r')
            .trim();
        if word.is_empty() {
            continue;
        }
        // First wins: a duplicated form keeps its best (earliest) rank.
        map.entry(word).or_insert(i as u32);
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_lists_are_ordered_most_frequent_first() {
        // These function words top every subtitle corpus in their language; if
        // this ever fails a vendored file was re-sorted and every rank-derived
        // decision in the codebase (bands, lemma disambiguation) silently
        // changed meaning.
        for (lang, top, ordinary) in [
            ("es", "de", "casa"),
            ("fr", "de", "maison"),
            ("de", "ich", "haus"),
        ] {
            let top_rank = rank(lang, top).unwrap_or_else(|| {
                panic!("`{top}` must be in the {lang} list")
            });
            let ordinary_rank = rank(lang, ordinary).unwrap_or_else(|| {
                panic!("`{ordinary}` must be in the {lang} top 20k")
            });
            assert!(
                top_rank < ordinary_rank,
                "{lang}: {top} ({top_rank}) \
                 should outrank {ordinary} ({ordinary_rank})"
            );
            assert!(
                top_rank < 20,
                "{lang}: {top} should be in the top 20, was {top_rank}"
            );
        }
    }

    #[test]
    fn off_list_words_have_no_rank() {
        for lang in ["es", "fr", "de"] {
            assert_eq!(rank(lang, "zzzznotaword"), None);
            assert_eq!(rank(lang, ""), None);
        }
    }

    #[test]
    fn japanese_ships_lemma_frequency_ranks() {
        assert!(list_for("ja").is_some());
        for common in ["言う", "思う", "見る", "する", "食べる", "行く"]
        {
            let common_rank = rank("ja", common)
                .unwrap_or_else(|| panic!("{common} must be ranked"));
            let rare_rank = rank("ja", "畜産").expect("畜産 must be ranked");
            assert!(
                common_rank < rare_rank,
                "{common} ({common_rank}) must outrank 畜産 ({rare_rank})"
            );
        }
    }

    #[test]
    fn the_lists_are_the_expected_size() {
        for lang in ["es", "fr", "de"] {
            let n = len(lang).expect("shipped list");
            assert!(
                (19_000..=20_000).contains(&n),
                "{lang}: expected ~20k entries, got {n}"
            );
        }
        let ja = len("ja").expect("shipped Japanese list");
        assert!(
            (14_000..=15_000).contains(&ja),
            "ja: expected ~15k entries, got {ja}"
        );
    }

    #[test]
    fn surface_forms_can_outrank_their_own_infinitive() {
        // The property that makes `family_rank` necessary in the analyzer.
        // Documented as a test so a future re-vendoring that switches to a
        // lemma list makes the assumption fail loudly instead of quietly
        // changing how ambiguous forms resolve.
        let pasa = rank("es", "pasa").expect("pasa");
        let pasar = rank("es", "pasar").expect("pasar");
        assert!(
            pasa < pasar,
            "expected the conjugation to outrank the infinitive"
        );
    }

    #[test]
    fn the_lists_are_lowercase() {
        // The German lemma table is case-folded at load to meet these keys. If
        // a re-vendoring ever shipped cased forms, that fold would stop lining
        // up and every German noun would score as off-list — silently, since
        // `rank` returns None for both "rare" and "wrong case".
        for lang in ["es", "fr", "de"] {
            let text = list_for(lang).expect("shipped list");
            let cased =
                text.lines().find(|w| w.chars().any(char::is_uppercase));
            assert!(
                cased.is_none(),
                "{lang}: expected an all-lowercase list, found {cased:?}"
            );
        }
    }
}
