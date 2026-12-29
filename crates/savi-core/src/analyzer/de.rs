use super::dict_backed::{self, LemmaTable, Spec};
use super::{AnalyzedToken, Analyzer};
use std::collections::HashSet;
use std::sync::OnceLock;

/// German analyzer (SV-33), the same dictionary-backed shape as
/// [`super::es`]: 358,473 form→lemma pairs, ambiguity resolved against the
/// vendored frequency list, function-word stoplist on surface AND lemma.
///
/// Data: `data/lemmatization-de.txt` (ODbL) + `data/frequency-de.txt`
/// (CC BY-SA 4.0); see the attribution files next to each.
///
/// ## Case folding is not optional here
///
/// German capitalizes every noun, so 80,061 of the table's lines read
/// `Aal<TAB>Aale`. The analyzer lowercases a surface before looking it up
/// (lemmas are database keys, and a surface arriving from ambient ASR is
/// not reliably cased), so the table is folded at load — see
/// [`super::dict_backed::Spec::fold_case`] and
/// `data/LEMMATIZATION-DE-ATTRIBUTION.md`. Folding merges pairs that were
/// distinct upstream (`Sie`/`sie`, `Arm`/`arm`, `Weg`/`weg`); those become
/// ordinary ambiguous forms and go through the same frequency-ranked
/// disambiguator everything else does.
///
/// ## Two things this cannot do
///
/// - **Compounds.** `Haustürschlüssel` is not in any word list and never
///   will be — German compounding is productive. Unknown compounds fall
///   through to the lowercased surface as their own lemma. That is honest
///   (the learner did meet that word) but tracks a compound separately
///   from its parts.
/// - **Separable verbs.** `macht … auf` cannot be rejoined without a
///   parser: the particle filters out as a function word and the finite
///   verb lemmatizes to `machen`, not `aufmachen`.
///
/// Both are accepted limitations of a dictionary-only analyzer, recorded
/// so they are not mistaken for bugs. Fixing either needs real morphology
/// (German's equivalent of the Japanese path's lindera), not a bigger list.
pub struct DeAnalyzer;

fn spec() -> &'static Spec {
    &Spec {
        lang: "de",
        fold_case: true,
        stopwords,
        fallback: None,
    }
}

fn table() -> &'static LemmaTable {
    static TABLE: OnceLock<LemmaTable> = OnceLock::new();
    TABLE.get_or_init(|| dict_backed::load(spec()))
}

/// Structural function words: articles in every case, pronouns,
/// prepositions, conjunctions, and the sein/haben/werden cores. Lowercase
/// (the table and the frequency list are both folded to match).
///
/// **Deliberately NOT a frequency list**, for the reason spelled out in
/// [`super::fr::STOPWORDS`]: this filter runs at INGEST, so an exclusion
/// here is permanent and unrecoverable. Lexical adverbs a beginner must
/// learn (`sehr`, `gut`, `immer`, `wieder`, `schon`, `auch`, `viel`) are
/// deliberately absent.
///
/// **`sie` is in the list and `Sie` cannot be told apart from it.** After
/// folding, the polite "you", "she" and "they" are one token; all three
/// readings are structural, so the entry is correct for every one of them.
///
/// Kept in sync with the extension's `GERMAN_STOPWORDS` mirror (asbplayer
/// `extension/src/savi/gloss.ts`), which must never gloss a word this list
/// makes unreviewable.
const STOPWORDS: &[&str] = &[
    "aber", "alle", "allem", "allen", "aller", "alles", "als", "am", "an",
    "ander", "andere", "anderem", "anderen", "anderer", "anderes", "auf",
    "aus", "bei", "bin", "bis", "bist", "da", "damit", "dann", "das", "dass",
    "dein", "deine", "deinem", "deinen", "deiner", "dem", "den", "denn", "der",
    "deren", "des", "dessen", "dich", "die", "dies", "diese", "diesem",
    "diesen", "dieser", "dieses", "dir", "doch", "dort", "du", "durch", "ein",
    "eine", "einem", "einen", "einer", "eines", "er", "es", "euch", "euer",
    "eure", "für", "gegen", "gewesen", "hab", "habe", "haben", "hat", "hatte",
    "hatten", "hattest", "hattet", "hier", "hin", "ich", "ihm", "ihn", "ihnen",
    "ihr", "ihre", "ihrem", "ihren", "ihrer", "ihres", "im", "in", "ins",
    "ist", "jede", "jedem", "jeden", "jeder", "jedes", "jene", "jenem",
    "jenen", "jener", "jenes", "kann", "kein", "keine", "keinem", "keinen",
    "keiner", "keines", "man", "mein", "meine", "meinem", "meinen", "meiner",
    "meines", "mich", "mir", "mit", "muss", "nach", "nicht", "nichts", "noch",
    "nun", "nur", "ob", "oder", "ohne", "sein", "seine", "seinem", "seinen",
    "seiner", "seines", "seid", "sich", "sie", "sind", "so", "solche",
    "solchem", "solchen", "solcher", "solches", "soll", "sollen", "sondern",
    "um", "und", "uns", "unser", "unsere", "unserem", "unseren", "unserer",
    "unseres", "unter", "vom", "von", "vor", "war", "waren", "warst", "wart",
    "was", "weg", "weil", "welche", "welchem", "welchen", "welcher", "welches",
    "wenn", "wer", "werde", "werden", "wie", "wir", "wird", "wirst", "wo",
    "wurde", "wurden", "während", "über",
];

fn stopwords() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| STOPWORDS.iter().copied().collect())
}

impl Analyzer for DeAnalyzer {
    fn lang(&self) -> &'static str {
        "de"
    }

    fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
        dict_backed::analyze(spec(), table(), text)
    }
}
