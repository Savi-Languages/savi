use super::*;

fn lemmas(text: &str) -> Vec<String> {
    FrAnalyzer
        .reportable_lemmas(text)
        .into_iter()
        .map(|t| t.lemma)
        .collect()
}

#[test]
fn registry_builds_french_lazily_on_first_get() {
    let reg = AnalyzerRegistry::new();
    let fr = reg.get("fr").expect("fr analyzer builds lazily");
    assert_eq!(fr.lang(), "fr");
    assert!(reg.get("fr").is_some(), "cached afterwards");
}

#[test]
fn conjugations_fold_onto_one_lemma() {
    // The whole point of a dictionary-backed analyzer over the
    // stopword-only `en` shape: five surfaces the learner meets as one word
    // become one row in the word list, not five.
    for form in [
        "parle", "parles", "parlons", "parlez", "parlé", "parlait", "parlerai",
    ] {
        assert_eq!(lemmas(form), vec!["parler"], "{form}");
    }
    for form in ["mange", "mangeons", "mangé", "manger"] {
        assert_eq!(lemmas(form), vec!["manger"], "{form}");
    }
}

#[test]
fn plurals_fold_onto_the_singular() {
    for (plural, singular) in [
        ("maisons", "maison"),
        ("femmes", "femme"),
        ("livres", "livre"),
        ("enfants", "enfant"),
    ] {
        assert_eq!(lemmas(plural), vec![singular], "{plural}");
    }
}

#[test]
fn elision_never_becomes_a_word() {
    // The tokenizer splits on the apostrophe, so `qu'il` yields `qu` + `il`
    // and `l'homme` yields `l` + `homme`. The single letters fall to the
    // short-token rule; `qu` is two characters and would be glossed as a
    // word if the stoplist did not carry it. Both are the reason no
    // French-specific fallback rule exists.
    assert_eq!(lemmas("qu'il parle"), vec!["parler"]);
    assert_eq!(lemmas("l'homme"), vec!["homme"]);
    assert_eq!(lemmas("j'ai vu l'eau"), vec!["voir", "eau"]);
    assert!(
        lemmas("qu").is_empty(),
        "`qu` is an elision fragment, not a word"
    );
}

#[test]
fn noise_policy_drops_function_words_and_short_tokens() {
    // Content words survive AS LEMMAS; articles, clitics, prepositions and
    // conjunctions are structural; numbers never tokenize.
    assert_eq!(
        lemmas("Je ne voulais pas parler avec elle de ça, tu sais ? 123"),
        vec!["vouloir", "parler", "savoir"]
    );
}

#[test]
fn conjugated_function_words_filter_via_their_lemma() {
    // "est"/"sont"/"avait" are not in the surface stoplist but lemmatize to
    // être/avoir, which are — the lemma-level check keeps auxiliary
    // conjugations out of reports while real verbs survive. `courant` is
    // the present participle of `courir` and survives AS its infinitive,
    // which is the same fold the conjugation test asserts.
    assert_eq!(lemmas("est sont avait courant"), vec!["courir"]);
}

#[test]
fn common_lexical_adverbs_are_reportable_not_grammar() {
    // The same distinction Spanish drew after `más` turned out to be
    // unglossable AND absent from the word list: these are lexical items on
    // any A1 list, and the gloss threshold — not a hardcoded stoplist —
    // decides when the learner has finished with them.
    for word in [
        "très", "bien", "aussi", "beaucoup", "déjà", "encore", "toujours",
    ] {
        assert!(
            !lemmas(word).is_empty(),
            "{word} must be trackable and glossable"
        );
    }
    // …while the structural glue around them stays filtered.
    for word in [
        "le", "la", "les", "de", "des", "que", "et", "à", "en", "pour",
    ] {
        assert!(
            lemmas(word).is_empty(),
            "{word} is structural and must stay filtered"
        );
    }
}

#[test]
fn the_lemmatizer_never_invents_a_word() {
    // Anything the dictionary misses falls through to the lowercased
    // surface unchanged — there is no French fallback rule that could
    // guess. Names must survive as themselves.
    for word in ["zzquimeur", "brigitte", "marseille"] {
        assert_eq!(FrAnalyzer.analyze(word)[0].lemma, word, "{word}");
    }
}
