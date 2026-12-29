use super::dict_backed::{self, LemmaTable, Spec};
use super::{AnalyzedToken, Analyzer};
use std::collections::HashSet;
use std::sync::OnceLock;

/// French analyzer (SV-33), the same dictionary-backed shape as
/// [`super::es`]: 224,002 form→lemma pairs, ambiguity resolved against the
/// vendored frequency list, function-word stoplist on surface AND lemma.
///
/// Data: `data/lemmatization-fr.txt` (ODbL) + `data/frequency-fr.txt`
/// (CC BY-SA 4.0); see the attribution files next to each.
///
/// **No fallback rules.** Spanish needs three (voseo present, voseo
/// imperative, enclitic pronouns) because the dataset omits Rioplatense
/// forms; French has no comparable gap. Elision is handled by tokenization
/// rather than by a rule — see [`STOPWORDS`].
pub struct FrAnalyzer;

fn spec() -> &'static Spec {
    &Spec {
        lang: "fr",
        // 49 of 224,002 lines carry an uppercase character (proper nouns).
        fold_case: false,
        stopwords,
        fallback: None,
    }
}

fn table() -> &'static LemmaTable {
    static TABLE: OnceLock<LemmaTable> = OnceLock::new();
    TABLE.get_or_init(|| dict_backed::load(spec()))
}

/// Structural function words: articles and partitives, clitic and
/// disjunctive pronouns, prepositions, conjunctions, and the
/// être/avoir/faire cores. Lowercase.
///
/// **Deliberately NOT a frequency list.** This filter runs at INGEST — a
/// dropped token never becomes a `TokenEncounter` at all — so unlike
/// lemmatization, which is re-derived at read time, anything excluded here
/// is excluded from history permanently and unrecoverably. The bar for
/// membership is "glossing this would be noise for every learner forever",
/// not "this word is common". Lexical items a beginner must actually learn
/// (`très`, `bien`, `aussi`, `beaucoup`, `déjà`, `encore`, `toujours`)
/// are deliberately absent, for the same reason Spanish removed `más` —
/// they self-resolve once known, because the gloss threshold reads the
/// scheduler's proficiency, and a hardcoded list pre-empting that decision
/// was the bug.
///
/// **`qu` earns its place.** The tokenizer splits on the apostrophe, so
/// `qu'il` yields `qu` + `il`. The other elided clitics (`j'`, `l'`, `d'`,
/// `n'`, `s'`, `t'`, `c'`, `m'`) are single letters and fall to the
/// short-token rule on their own; `qu` is two characters and would
/// otherwise be glossed as a word.
///
/// Kept in sync with the extension's `FRENCH_STOPWORDS` mirror (asbplayer
/// `extension/src/savi/gloss.ts`), which must never gloss a word this list
/// makes unreviewable.
const STOPWORDS: &[&str] = &[
    "a", "ai", "aie", "aient", "aies", "ait", "as", "au", "aucun", "aucune",
    "aura", "aurai", "auraient", "aurais", "aurait", "auras", "aurez",
    "auriez", "aurions", "aurons", "auront", "aux", "avaient", "avais",
    "avait", "avec", "avez", "aviez", "avions", "avoir", "avons", "ayant",
    "ayez", "ayons", "ce", "ceci", "cela", "celle", "celles", "celui", "ces",
    "cet", "cette", "ceux", "chaque", "chez", "comme", "contre", "dans", "de",
    "des", "donc", "du", "dont", "elle", "elles", "en", "entre", "es", "est",
    "et", "eu", "eux", "furent", "fus", "fusse", "fussent", "fut", "ici", "il",
    "ils", "je", "la", "le", "les", "leur", "leurs", "lui", "ma", "mais", "me",
    "mes", "moi", "mon", "ne", "ni", "nos", "notre", "nous", "on", "ont", "ou",
    "par", "pas", "pour", "qu", "quand", "que", "quel", "quelle", "quelles",
    "quels", "qui", "quoi", "sa", "sans", "se", "sera", "serai", "seraient",
    "serais", "serait", "seras", "serez", "seriez", "serions", "serons",
    "seront", "ses", "si", "soient", "sois", "soit", "sommes", "son", "sont",
    "sous", "soyez", "soyons", "sur", "ta", "te", "tes", "toi", "ton", "tu",
    "un", "une", "vos", "votre", "vous", "y", "ça", "étaient", "étais",
    "était", "étant", "été", "étiez", "étions", "être", "êtes", "où",
];

fn stopwords() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| STOPWORDS.iter().copied().collect())
}

impl Analyzer for FrAnalyzer {
    fn lang(&self) -> &'static str {
        "fr"
    }

    fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
        dict_backed::analyze(spec(), table(), text)
    }
}
