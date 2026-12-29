use super::*;

fn lemmas(text: &str) -> Vec<String> {
    DeAnalyzer
        .reportable_lemmas(text)
        .into_iter()
        .map(|t| t.lemma)
        .collect()
}

#[test]
fn registry_builds_german_lazily_on_first_get() {
    let reg = AnalyzerRegistry::new();
    let de = reg.get("de").expect("de analyzer builds lazily");
    assert_eq!(de.lang(), "de");
    assert!(reg.get("de").is_some(), "cached afterwards");
}

#[test]
fn case_folding_makes_the_table_reachable_at_all() {
    // 80,061 of the table's 358,473 lines are capitalized, because German
    // capitalizes every noun. The analyzer lowercases a surface before
    // looking it up, so without `Spec::fold_case` EVERY German noun would
    // miss the dictionary and fall through to its own surface — the
    // analyzer would silently degrade to the stopword-only `en` shape and
    // no test that only checked verbs would notice.
    assert_eq!(
        lemmas("Bücher"),
        vec!["buch"],
        "a capitalized plural must resolve"
    );
    assert_eq!(lemmas("Kinder"), vec!["kind"]);
    assert_eq!(lemmas("Männer"), vec!["mann"]);
}

#[test]
fn a_noun_is_not_absorbed_by_a_rare_verb_that_shares_its_forms() {
    // German's version of the `casa` → `casar` bug, and the reason
    // `family_rank` no longer short-circuits for the citation candidate.
    //
    // `Hause` (rank 249, from "zu Hause") is listed under BOTH the noun
    // `Haus` and the rare verb `hausen`. While the citation candidate was
    // scored by its bare rank and its rival by a whole family, the verb
    // could claim the noun's own dative and the noun could not: `Haus` →
    // `hausen` (to dwell), `Häuser` → `haus`. One word, two entries.
    //
    // Spanish nouns barely inflect, so its suite could not have caught
    // this; German nouns decline, so every declining noun was at risk.
    for form in ["Haus", "Häuser", "Hause", "Hauses"] {
        assert_eq!(lemmas(form), vec!["haus"], "{form} must land on the noun");
    }
    // The property that was actually broken — asserting the singular alone
    // would pass with the split still there.
    assert_eq!(lemmas("Haus"), lemmas("Häuser"));
}

#[test]
fn verbs_fold_to_the_infinitive() {
    for form in ["gehe", "gehst", "geht", "gingen", "gegangen"] {
        assert_eq!(lemmas(form), vec!["gehen"], "{form}");
    }
    for form in ["spricht", "sprach", "gesprochen", "sprechen"] {
        assert_eq!(lemmas(form), vec!["sprechen"], "{form}");
    }
    // Suppletive comparatives resolve through the dictionary too.
    assert_eq!(lemmas("besser"), vec!["gut"]);
}

#[test]
fn noise_policy_drops_function_words_and_short_tokens() {
    assert_eq!(
        lemmas("Ich wollte nicht mit ihr darüber sprechen, weißt du? 123"),
        vec!["wollen", "darüber", "sprechen", "wissen"]
    );
}

#[test]
fn conjugated_function_words_filter_via_their_lemma() {
    // ist/war/wurde lemmatize to sein/werden, which are stopwords, while
    // the participle `laufend` survives as its infinitive `laufen`.
    assert_eq!(lemmas("ist war wurde laufend"), vec!["laufen"]);
}

#[test]
fn the_folded_sie_is_structural_under_every_reading() {
    // Folding merges the polite "Sie", "she" and "they" into one token.
    // All three readings are structural, so filtering it is correct for
    // each — but the merge is real and worth pinning, because it is the
    // clearest case where `fold_case` loses a distinction the source had.
    assert!(lemmas("Sie").is_empty());
    assert!(lemmas("sie").is_empty());
}

#[test]
fn compounds_fall_through_to_the_surface_without_inventing_a_lemma() {
    // German compounding is productive, so no word list can cover it. An
    // unknown compound becomes its own lemma: honest (the learner did meet
    // that word) but tracked separately from its parts. Documented as a
    // test so it is not mistaken for a bug — fixing it needs real
    // morphology, not a bigger list.
    assert_eq!(lemmas("Haustürschlüssel"), vec!["haustürschlüssel"]);
    // …and it must not be mangled into something that is not a word.
    assert_eq!(
        DeAnalyzer.analyze("Haustürschlüssel")[0].lemma,
        "haustürschlüssel"
    );
}

#[test]
fn genuine_syncretism_still_picks_a_real_word() {
    // `arbeiten` is honestly both the verb infinitive and the plural of
    // `Arbeit`; frequency hands it to the noun. Like Spanish's `pasa`
    // (passes / raisin), this is a DELIBERATE non-fix: one lemma per form
    // cannot be resolved without the sentence. The correctness claim is the
    // narrower one — the learner is never shown a word that was not a
    // plausible reading of what they heard.
    for (form, readings) in [
        ("arbeiten", ["arbeit", "arbeiten"]),
        ("sein", ["sein", "sein"]),
    ] {
        let got = DeAnalyzer.analyze(form)[0].lemma.clone();
        assert!(
            readings.contains(&got.as_str()),
            "{form} → {got}, not one of {readings:?}"
        );
    }
}

#[test]
fn disambiguation_is_deterministic() {
    // HashMap iteration order is randomized per process and the resolution
    // pass walks a HashMap, so an under-determined rule shows up as a lemma
    // that changes between loads.
    for word in ["haus", "arbeiten", "sie", "recht", "weg", "arm"] {
        let first = DeAnalyzer.analyze(word)[0].lemma.clone();
        for _ in 0..3 {
            assert_eq!(
                DeAnalyzer.analyze(word)[0].lemma,
                first,
                "{word} resolved unstably"
            );
        }
        assert!(!first.is_empty(), "{word} lost its lemma");
    }
}
