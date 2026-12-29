use super::*;

fn tok(pos: &str, pos_sub: &str) -> AnalyzedToken {
    AnalyzedToken {
        surface: "x".into(),
        lemma: "x".into(),
        pos: pos.into(),
        pos_sub: pos_sub.into(),
        reading: None,
    }
}

#[test]
fn noise_policy_keeps_content_words_only() {
    assert!(tok("名詞", "一般").is_reportable());
    assert!(tok("名詞", "サ変接続").is_reportable());
    assert!(tok("動詞", "自立").is_reportable());
    assert!(tok("形容詞", "自立").is_reportable());
    assert!(tok("副詞", "一般").is_reportable());

    // Noise: proper nouns, numerals, suffixes, non-independent verbs,
    // function words, interjections, symbols.
    assert!(!tok("名詞", "固有名詞").is_reportable());
    assert!(!tok("名詞", "数").is_reportable());
    assert!(!tok("名詞", "接尾").is_reportable());
    assert!(!tok("名詞", "代名詞").is_reportable());
    assert!(!tok("動詞", "非自立").is_reportable());
    assert!(!tok("助詞", "係助詞").is_reportable());
    assert!(!tok("助動詞", "*").is_reportable());
    assert!(!tok("感動詞", "*").is_reportable());
    assert!(!tok("記号", "句点").is_reportable());
}

struct Fake;
impl Analyzer for Fake {
    fn lang(&self) -> &'static str {
        "xx"
    }
    fn analyze(&self, _text: &str) -> Vec<AnalyzedToken> {
        vec![]
    }
}

#[test]
fn registry_serves_preloaded_and_none_for_unknown() {
    let reg = AnalyzerRegistry::new();
    reg.preload("xx", Arc::new(Fake));
    assert_eq!(reg.get("xx").map(|a| a.lang()), Some("xx"));
    // A language with no built-in analyzer and no preload resolves to None.
    assert!(reg.get("zz").is_none());
    for id in 0..10 {
        assert!(reg.get(&format!("missing-{id}")).is_none());
    }
    assert_eq!(reg.cache.lock().unwrap().len(), 1);
}

#[test]
fn registry_builds_spanish() {
    let reg = AnalyzerRegistry::new();
    assert_eq!(reg.get("es").map(|a| a.lang()), Some("es"));
}

#[test]
fn spanish_lemmatizes_through_the_dictionary() {
    let tokens = EsAnalyzer.analyze("¡La niña COMIÓ manzanas rápidamente!");
    let lemmas: Vec<&str> = tokens.iter().map(|t| t.lemma.as_str()).collect();
    // Dictionary lemmas: comió→comer, manzanas→manzana, niña→niño (the
    // dataset folds gender); rápidamente is absent → surface fallback.
    // `la` is one of the ambiguous forms (the dataset offers `el` and
    // `lo`, and `la` is itself a lemma); since 0.25.0 the citation form
    // wins. Every candidate is a stopword, so this never reaches a word
    // list either way — the assertion just pins the resolution.
    assert_eq!(
        lemmas,
        vec!["la", "niño", "comer", "manzana", "rápidamente"]
    );
    // Surfaces keep their original casing; punctuation never tokenizes.
    assert_eq!(tokens[2].surface, "COMIÓ");
}

/// A common noun must not be filed under a rare verb it happens to
/// conjugate to.
///
/// The dataset is `lemma <TAB> form` and omits identity pairs, so `casa`
/// appeared exactly ONCE in 497k lines — as a form of `casar` — while the
/// noun existed only as the lemma of `casas`. One claimant meant no
/// collision, so `disambiguate` never ran and its Rule 1 ("the citation
/// form joins the race") never fired.
///
/// Founder-visible two ways: a vocabulary split by NUMBER (`discurso` under
/// `discursar`, `discursos` under `discurso` — one word, two entries), and
/// gloss decisions made against a lemma the learner never met. 179 of the
/// 1,200 commonest Spanish words were affected.
#[test]
fn a_noun_is_not_absorbed_by_a_verb_that_conjugates_to_it() {
    let lemma_of = |w: &str| EsAnalyzer.reportable_lemmas(w)[0].lemma.clone();

    // The reported cases.
    assert_eq!(lemma_of("discurso"), "discurso", "was `discursar`");
    assert_eq!(lemma_of("discursos"), "discurso", "and the plural agrees");
    // Singular and plural on ONE lemma is the property that was broken —
    // asserting only the singular would pass with the split still there.
    assert_eq!(lemma_of("discurso"), lemma_of("discursos"));

    // …and the commonest casualties.
    assert_eq!(
        lemma_of("casa"),
        "casa",
        "rank 90, was filed under `casar` (2631)"
    );
    assert_eq!(lemma_of("casa"), lemma_of("casas"));
    assert_eq!(lemma_of("agua"), "agua", "was `aguar`");
    assert_eq!(lemma_of("amigo"), "amigo", "was `amigar`");
    assert_eq!(lemma_of("calle"), "calle", "was `callar`");
    assert_eq!(lemma_of("camino"), "camino", "was `caminar`");
}

/// The fix must not hand every ambiguous form to the noun. Where the verb
/// really is better attested, the existing frequency scoring still picks
/// it — otherwise this would trade one systematic error for its mirror.
#[test]
fn a_verb_still_wins_when_it_is_the_better_attested_reading() {
    // `busca`: the noun exists (rank 1029) but `buscar` (634) is commoner,
    // so the verb keeps the form.
    assert_eq!(EsAnalyzer.reportable_lemmas("busca")[0].lemma, "buscar");
    // Conjugations that are NOT also lemmas are untouched by this rule.
    assert_eq!(EsAnalyzer.reportable_lemmas("comió")[0].lemma, "comer");
    assert_eq!(EsAnalyzer.reportable_lemmas("metió")[0].lemma, "meter");
}

#[test]
fn spanish_merges_conjugations_onto_one_lemma() {
    // The word-box complaint that motivated this: entendés (voseo, via
    // the fallback rule — the dataset lacks voseo) and entiendo (dict)
    // must land on the SAME lemma.
    let a = &EsAnalyzer.reportable_lemmas("entendés")[0];
    let b = &EsAnalyzer.reportable_lemmas("entiendo")[0];
    assert_eq!(a.lemma, "entender");
    assert_eq!(b.lemma, "entender");

    // More voseo: hablás→hablar, vivís→vivir.
    assert_eq!(EsAnalyzer.reportable_lemmas("hablás")[0].lemma, "hablar");
    assert_eq!(EsAnalyzer.reportable_lemmas("vivís")[0].lemma, "vivir");
    // The voseo rule never invents non-words: a dictionary-missing name
    // ending in -és stays itself.
    assert_eq!(EsAnalyzer.analyze("zzandrés")[0].lemma, "zzandrés");
}

#[test]
fn spanish_lemmatizes_voseo_imperatives() {
    // Every one of these was a distinct off-list lemma in a real
    // Argentine season (SV-30's show selector): the vos imperative ends
    // in a stressed vowel the dataset doesn't list. Stem + r, accepted
    // only when the infinitive is a known lemma.
    for (form, lemma) in [
        ("tomá", "tomar"),
        ("esperá", "esperar"),
        ("dejá", "dejar"),
        ("decí", "decir"),
    ] {
        assert_eq!(
            EsAnalyzer.reportable_lemmas(form)[0].lemma,
            lemma,
            "{form}"
        );
    }
    // Never invents a word: an unknown -á form with no matching
    // infinitive stays itself.
    assert_eq!(EsAnalyzer.analyze("zzemá")[0].lemma, "zzemá");
}

#[test]
fn spanish_strips_enclitic_pronouns() {
    // Imperative/infinitive/gerund + attached pronoun(s), same field
    // data: decime→decir, contame→contar, siéntelo→sentir (enclisis
    // shifts a written accent onto the verb), contámelo→contar (double
    // clitic), mirándote→mirar (gerund).
    for (form, lemma) in [
        ("decime", "decir"),
        ("contame", "contar"),
        ("decile", "decir"),
        ("siéntelo", "sentir"),
        ("contámelo", "contar"),
        ("mirándote", "mirar"),
    ] {
        assert_eq!(
            EsAnalyzer.reportable_lemmas(form)[0].lemma,
            lemma,
            "{form}"
        );
    }
}

#[test]
fn enclitic_deaccenting_only_undoes_what_enclisis_added() {
    // Spanish written accents mark stress relative to word LENGTH, so
    // attaching a pronoun forces the orthography to add one (siente+lo →
    // siéntelo, now esdrújula). De-accenting the stripped base inverts
    // exactly that rule — and only that rule:
    //
    // 1. LEXICALLY persistent accents (hiato marks) survive, because the
    //    base is looked up AS-SPELLED before any de-accenting: ríete →
    //    "ríe" (dictionary hit with its accent) → reír. Reversing the
    //    lookup order would miss "rie" and lose the word.
    assert_eq!(EsAnalyzer.reportable_lemmas("ríete")[0].lemma, "reír");
    assert_eq!(EsAnalyzer.reportable_lemmas("oírme")[0].lemma, "oír");
    // 2. Enclisis-ADDED accents are removed: dímelo → strip "melo" →
    //    "dí" → de-accent → the monosyllabic-imperative map → decir.
    assert_eq!(EsAnalyzer.reportable_lemmas("dímelo")[0].lemma, "decir");
    assert_eq!(EsAnalyzer.reportable_lemmas("tómalo")[0].lemma, "tomar");
    // The rest of the closed monosyllabic class: hazlo, ponte, dame.
    assert_eq!(EsAnalyzer.reportable_lemmas("hazlo")[0].lemma, "hacer");
    assert_eq!(EsAnalyzer.reportable_lemmas("ponte")[0].lemma, "poner");
    assert_eq!(EsAnalyzer.reportable_lemmas("dame")[0].lemma, "dar");
    // Infinitive + clitic resolves through the lemma set — but only
    // after every split has failed to read as a conjugated FORM, so a
    // mis-split can't land on a short noun (sién|telo → "sien", temple).
    assert_eq!(EsAnalyzer.reportable_lemmas("hacerlo")[0].lemma, "hacer");
    // 3. Monosyllabic diacritic pairs (té/te, sé/se) are untouchable —
    //    the ≥3-char base guard rejects them long before any lookup.
    assert_eq!(EsAnalyzer.analyze("zzté")[0].lemma, "zzté");
}

#[test]
fn enclitic_stripping_never_invents_words() {
    // Names and unknowns that merely END in clitic-shaped letters must
    // fall through unchanged — every strip is dictionary-validated.
    for name in ["lupe", "fede", "ciska", "zzquime"] {
        assert_eq!(EsAnalyzer.analyze(name)[0].lemma, name, "{name}");
    }
    // A dictionary word never even reaches the fallback.
    assert_eq!(EsAnalyzer.reportable_lemmas("chisme")[0].lemma, "chisme");
}

/// The founder's bug report, verbatim: the "known" word list held `miar`
/// (to meow) and `amigar`, words they had never met. Both were real forms
/// they HAD met — `mía`, `amiga` — sent to the wrong lemma because the
/// dictionary offers several and the loader kept whichever line came
/// first. The file is sorted by lemma, so "first" meant "alphabetically
/// earliest", which lands on the rare verb almost every time.
#[test]
fn ambiguous_forms_resolve_to_the_word_the_learner_actually_met() {
    let lemma = |w: &str| EsAnalyzer.analyze(w)[0].lemma.clone();

    // The four reported words.
    assert_eq!(lemma("mía"), "mío"); // was `miar`, to meow
    assert_eq!(lemma("amiga"), "amigo"); // was `amigar`
    assert_eq!(lemma("amigas"), "amigo");

    // Same class, caught while investigating: a rare denominal verb
    // beating the common word it is derived from.
    assert_eq!(lemma("hermana"), "hermano"); // was `hermanar`
    assert_eq!(lemma("esposa"), "esposo"); // was `esposar`
    assert_eq!(lemma("linda"), "lindo"); // was `lindar`
    assert_eq!(lemma("haciendo"), "hacer"); // was `hacendar`
    assert_eq!(lemma("podemos"), "poder"); // was `podar`, to prune
    assert_eq!(lemma("siento"), "sentir"); // was `sentar`, to seat
    assert_eq!(lemma("sale"), "salir"); // was `salar`, to salt
}

#[test]
fn a_word_is_never_lemmatized_to_a_digit() {
    // The dictionary maps ordinals onto numerals, which is fine for a
    // parser and useless in a learner's word list — `primera` showed up
    // there as "1".
    assert_eq!(EsAnalyzer.analyze("primera")[0].lemma, "primero");
    assert_eq!(EsAnalyzer.analyze("segundo")[0].lemma, "segundo");
    assert_eq!(EsAnalyzer.analyze("cuarto")[0].lemma, "cuarto");
}

#[test]
fn a_citation_form_is_its_own_lemma() {
    // `idea` is a noun before it is "he/she devises", and `mano` is a hand
    // rather than a conjugation of `manar`. Both previously resolved to
    // the verb because the verb sorts earlier.
    assert_eq!(EsAnalyzer.analyze("idea")[0].lemma, "idea");
    assert_eq!(EsAnalyzer.analyze("mano")[0].lemma, "mano");
}

#[test]
fn a_lemma_is_scored_by_its_family_not_by_its_own_spelling() {
    // The vendored list ranks SURFACE forms, so an infinitive is written
    // far less often than its own conjugations. Scoring a candidate by its
    // own rank therefore measures the wrong thing; `family_rank` measures
    // the lemma. `basta` is the clean demonstration — no citation form
    // competes, and the common verb `bastar` beats the rare adjective
    // `basto` only because the family carries it.
    assert_eq!(EsAnalyzer.analyze("basta")[0].lemma, "bastar");
    assert_eq!(EsAnalyzer.analyze("media")[0].lemma, "medio");
    assert_eq!(EsAnalyzer.analyze("sale")[0].lemma, "salir");
}

#[test]
fn a_conjugation_that_is_also_a_noun_keeps_the_form_the_learner_heard() {
    // `pasa` is both "he/she passes" and "raisin"; `queda` both "remains"
    // and "curfew". The dictionary offers the verb, and the form is itself
    // a citation form, so rule 1 keeps it as its own lemma.
    //
    // This is a DELIBERATE non-fix, documented so it is not mistaken for
    // an oversight. Distinguishing the readings needs the sentence, which
    // a form→lemma table plus a surface frequency list cannot supply. The
    // cost is a coverage loss — `pasa` no longer merges with `pasó` — and
    // the benefit is that the alternative failure mode is impossible: the
    // learner is never shown a word they did not meet. Chasing the merge
    // instead cost `mano` and `cuarto`, which resolved to `manar` and
    // `cuartar`, and that is the trade this rule refuses.
    for word in ["pasa", "queda", "falta", "suelo"] {
        assert_eq!(EsAnalyzer.analyze(word)[0].lemma, word);
    }
}

#[test]
fn disambiguation_is_deterministic_and_total() {
    // Whatever the rule decides, it must decide the SAME thing every load
    // (HashMap iteration order is randomized per process, and the
    // resolution pass walks a HashMap) and must never leave a form
    // unmapped or map it to something absent from the dictionary.
    let probes = [
        "mía", "amiga", "pasa", "idea", "primera", "vino", "fue", "di", "ven",
        "media",
    ];
    for word in probes {
        let first = EsAnalyzer.analyze(word)[0].lemma.clone();
        for _ in 0..3 {
            assert_eq!(
                EsAnalyzer.analyze(word)[0].lemma,
                first,
                "{word} resolved unstably"
            );
        }
        assert!(!first.is_empty(), "{word} lost its lemma");
    }
}

#[test]
fn genuine_syncretism_still_picks_a_real_word() {
    // `fue` is honestly both `ser` and `ir`; `di` is both `dar` and
    // `decir`. No lexical rule recovers the reading without the sentence,
    // and this test does not pretend otherwise — it only pins that the
    // answer is one of the plausible readings rather than a third word.
    // That is the whole correctness claim: never show a learner a word
    // that was not a reading of what they heard.
    for (form, readings) in [
        ("fue", ["ser", "ir"]),
        ("di", ["dar", "decir"]),
        ("ven", ["venir", "ver"]),
    ] {
        let got = EsAnalyzer.analyze(form)[0].lemma.clone();
        assert!(
            readings.contains(&got.as_str()),
            "{form} → {got}, not one of {readings:?}"
        );
    }
}

#[test]
fn spanish_noise_policy_drops_function_words_and_short_tokens() {
    let lemmas: Vec<String> = EsAnalyzer
        .reportable_lemmas("Yo no quería hablar con ella de eso, ¿sabes? 123")
        .into_iter()
        .map(|t| t.lemma)
        .collect();
    // Content words survive AS LEMMAS (quería→querer, sabes→saber);
    // yo/no/con/ella/de/eso are stopwords, numbers never tokenize, and
    // single letters are noise.
    assert_eq!(lemmas, vec!["querer", "hablar", "saber"]);
}

#[test]
fn spanish_filters_conjugated_function_words_via_their_lemma() {
    // "estuvieron"/"seré" are not in the stoplist but lemmatize to
    // "estar"/"ser", which are — the lemma-level check keeps auxiliary
    // conjugations out of reports while real verbs survive as lemmas.
    let tokens = EsAnalyzer.reportable_lemmas("estuvieron seré corriendo");
    let lemmas: Vec<&str> = tokens.iter().map(|t| t.lemma.as_str()).collect();
    assert_eq!(lemmas, vec!["correr"]);
}

#[test]
fn common_lexical_adverbs_are_reportable_not_grammar() {
    // The founder's report: "más" in "no sé qué más querés" was never
    // glossed, never translated, and absent from the word list — because
    // it sat in STOPWORDS, and that filter runs at INGEST, so no encounter
    // was ever written. These nine are lexical items on any A1 wordlist,
    // not grammatical glue; a beginner has to learn them.
    for word in [
        "más", "bien", "muy", "también", "tampoco", "algo", "así", "aunque",
        "según",
    ] {
        let lemmas = EsAnalyzer.reportable_lemmas(word);
        assert!(!lemmas.is_empty(), "{word} must be trackable and glossable");
    }

    // The founder's own line, end to end.
    let lemmas: Vec<String> = EsAnalyzer
        .reportable_lemmas("no sé qué más querés")
        .into_iter()
        .map(|t| t.lemma)
        .collect();
    assert!(lemmas.contains(&"más".to_string()), "got {lemmas:?}");

    // …while the structural glue around it stays filtered. That is the
    // distinction the list is now drawing.
    for word in ["el", "la", "de", "que", "y", "se", "lo", "por", "para"] {
        assert!(
            EsAnalyzer.reportable_lemmas(word).is_empty(),
            "{word} is structural and must stay filtered"
        );
    }
}

#[test]
fn glossable_words_are_always_reviewable_words() {
    // The founder's worry, concretely: "voy" is glossed on screen but — if
    // the analyzer dropped it — could never enter review, so it would stay
    // glossed forever with no way to learn it. The two filters must nest:
    // anything the extension glosses has to survive `reportable_lemmas`.
    //
    // The extension's stoplist is SURFACE-form (ported from STOPWORDS),
    // while this side ALSO drops conjugations whose LEMMA is a function
    // word. That asymmetry is exactly where a word can fall through, so
    // pin the founder's example and its neighbours.
    let lemmas = |text: &str| -> Vec<String> {
        EsAnalyzer
            .reportable_lemmas(text)
            .into_iter()
            .map(|t| t.lemma)
            .collect()
    };

    // "voy" → "ir": a real content verb, kept. It can be glossed AND
    // reviewed, so the loop closes.
    assert_eq!(lemmas("voy"), vec!["ir"], "voy must stay reviewable");

    // "fuimos" maps to BOTH `ir` and `ser`; the `ir` reading wins, so it
    // stays reportable — and the extension must keep glossing it.
    assert_eq!(lemmas("fuimos"), vec!["ir"]);

    // Auxiliaries the extension's surface list also misses, but whose
    // every lemma IS a stopword — dropped here, so glossing them would
    // create permanently-labelled dead ends. The fork's
    // SPANISH_AUXILIARY_FORMS list is generated from exactly this set.
    for aux in ["estuvieron", "seré"] {
        assert!(
            lemmas(aux).is_empty(),
            "{aux} is an auxiliary conjugation and must not be reportable"
        );
    }
}

#[test]
fn en_analyzer_reports_content_words_and_filters_function_words() {
    let tokens = EnAnalyzer
        .reportable_lemmas("The quick fox is running through the garden");
    let surfaces: Vec<&str> =
        tokens.iter().map(|t| t.surface.as_str()).collect();
    assert_eq!(surfaces, vec!["quick", "fox", "running", "garden"]);
    assert!(tokens.iter().all(|t| t.pos == "content"));
    assert_eq!(tokens[2].lemma, "running"); // lowercase surface as lemma
}

#[test]
fn en_registry_builds_lazily() {
    let reg = AnalyzerRegistry::new();
    assert_eq!(reg.get("en").map(|a| a.lang()), Some("en"));
}
