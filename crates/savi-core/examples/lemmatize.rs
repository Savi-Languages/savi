//! What does the analyzer make of these words?
//!
//! Lemmatization is context-free — one lemma per surface form, chosen once at
//! table-build time — and that is invisible until two forms of what a learner
//! thinks is "one word" land in the vocabulary as two lemmas. Both questions
//! this tool exists to answer arrived that way: `llama` (glossed as known
//! because it resolved to `llamar`) and `discurso`/`discursar`.
//!
//! Prints the lemma each surface resolves to, and whether it is reportable at
//! all (function words never enter the vocabulary).
//!
//!   cargo run -p savi-core --example lemmatize -- es discurso discursos llama
//!
//! With no words, it runs the cases above.
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (lang, words): (String, Vec<String>) = match args.split_first() {
        Some((lang, rest)) if !rest.is_empty() => (lang.clone(), rest.to_vec()),
        _ => (
            "es".into(),
            [
                "discurso",
                "discursos",
                "discursar",
                "llama",
                "llamas",
                "casa",
                "casas",
            ]
            .iter()
            .map(|s| s.to_string())
            .collect(),
        ),
    };

    let registry = savi_core::analyzer::AnalyzerRegistry::new();
    let Some(analyzer) = registry.get(&lang) else {
        println!("no analyzer for {lang}");
        return;
    };

    // The frequency rank of both the surface and the lemma it chose, because
    // rank is what `disambiguate` scores candidates by — so a surprising lemma
    // is usually a surprising rank, and printing the lemma alone hides that.
    //
    // Lowercased before the lookup, exactly as the analyzer does: the lists are
    // all-lowercase, so ranking a raw surface would print "—" for every German
    // noun and misattribute the reason.
    let rank = |w: &str| {
        savi_core::frequency::rank(&lang, &w.to_lowercase())
            .map_or("—".to_string(), |r| r.to_string())
    };

    println!(
        "\n  surface        → lemma          reportable  rank(surface)  \
         rank(lemma)"
    );
    println!(
        "  \
         ───────────────────────────────────────────────────────────"
    );
    for word in &words {
        // `analyze`, not `reportable_lemmas`, so a dropped token still shows
        // WHY it was dropped rather than silently vanishing.
        let tokens = analyzer.analyze(word);
        if tokens.is_empty() {
            println!("  {word:<14} → (no tokens)");
            continue;
        }
        for t in tokens {
            println!(
                "  {:<14} → {:<14} {:<11} {:<14} {}",
                t.surface,
                t.lemma,
                if t.is_reportable() { "yes" } else { "no" },
                rank(&t.surface),
                rank(&t.lemma),
            );
        }
    }
    println!();
}
