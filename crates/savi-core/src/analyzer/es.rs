use super::dict_backed::{self, LemmaTable, Spec};
use super::{AnalyzedToken, Analyzer};
use std::collections::HashSet;
use std::sync::OnceLock;

/// Spanish analyzer with DICTIONARY-BACKED lemmatization: Unicode-letter
/// tokenization, then form→lemma lookup in the vendored lemmatization
/// list (≈500k forms; `entiendo`/`entendés` → `entender`, `niña` →
/// `niño`), with a Rioplatense-voseo fallback rule and the lowercase
/// surface as the last resort. Events store surfaces and lemmas are
/// recomputed at Level 2, so this upgrade (2026-07) improved every
/// historical report retroactively — the same holds for the next one.
/// Noise policy: function-word stoplist applied to BOTH the surface and
/// its lemma (so `fuiste` → `ser` filters like `ser` itself does).
///
/// Data: `data/lemmatization-es.txt` (Open Database License — see
/// `data/LEMMATIZATION-ES-ATTRIBUTION.md`), `lemma<TAB>form` per line,
/// UTF-8 BOM + CRLF, vendored byte-exact. Loaded lazily on first use
/// (~40 MB resident once loaded; zero-copy slices into the static text).
///
/// The dictionary maps 5,877 forms to MORE THAN ONE lemma and offers no
/// ordering. `crate::frequency` breaks those ties (see
/// `dict_backed::disambiguate`) — the two files are read together, but
/// stay separately licensed and separately attributed, and neither is
/// modified or redistributed as a derived database.
///
/// The table loading, ambiguity resolution and tokenization all live in
/// [`super::dict_backed`], shared with French and German since 0.47.0.
/// What remains here is the part that is actually Spanish: the stopword
/// list, and the Rioplatense forms the dataset lacks.
pub struct EsAnalyzer;

fn spec() -> &'static Spec {
    &Spec {
        lang: "es",
        // 5 of 497,560 lines carry an uppercase character. Folding would
        // change nothing except which lemmas collide, so it stays off.
        fold_case: false,
        stopwords,
        fallback: Some(spanish_fallback),
    }
}

fn table() -> &'static LemmaTable {
    static TABLE: OnceLock<LemmaTable> = OnceLock::new();
    TABLE.get_or_init(|| dict_backed::load(spec()))
}

/// The Rioplatense shapes the dataset lacks, tried in order once the
/// dictionary has missed: the voseo PRESENT tense (hablás → hablar,
/// entendés → entender — stem + ar/er/ir), the voseo IMPERATIVE (tomá →
/// tomar), and enclitic pronouns (decime → decir, siéntelo → sentir). A
/// real Argentine season put dozens of these on the off-list tail as their
/// own junk lemmas (SV-30).
///
/// Every rule is dictionary-validated — the candidate must already be a
/// known lemma — so none of them can invent a non-word. `None` means "no
/// Spanish rule applies", and the caller falls back to the surface.
fn spanish_fallback(lower: &str) -> Option<String> {
    let table = table();
    for (suffix, infinitive_ending) in
        [("ás", "ar"), ("és", "er"), ("ís", "ir")]
    {
        if let Some(stem) = lower.strip_suffix(suffix) {
            if stem.chars().count() >= 2 {
                let candidate = format!("{stem}{infinitive_ending}");
                if table.is_lemma(candidate.as_str()) {
                    return Some(candidate);
                }
            }
        }
    }
    voseo_imperative(lower, false).or_else(|| enclitic_stripped(lower))
}

/// Vos imperative: stem + stressed final vowel (`tomá`, `vendé`, `decí`)
/// → stem + r, accepted only when that infinitive is a known lemma.
///
/// `bare_vowels` additionally tries unaccented finals — ONLY safe after
/// enclitic stripping, where the written accent legitimately disappears
/// (`decime` → base `deci` → `decir`). A standalone unknown ending in a
/// plain vowel is usually a name or loanword, not an imperative.
fn voseo_imperative(lower: &str, bare_vowels: bool) -> Option<String> {
    let table = table();
    const ACCENTED: [(&str, &str); 3] = [("á", "ar"), ("é", "er"), ("í", "ir")];
    const BARE: [(&str, &str); 3] = [("a", "ar"), ("e", "er"), ("i", "ir")];
    let pairs: &[(&str, &str)] = if bare_vowels {
        &[
            ACCENTED[0],
            ACCENTED[1],
            ACCENTED[2],
            BARE[0],
            BARE[1],
            BARE[2],
        ]
    } else {
        &ACCENTED
    };
    for (suffix, infinitive_ending) in pairs {
        if let Some(stem) = lower.strip_suffix(suffix) {
            if stem.chars().count() >= 2 {
                let candidate = format!("{stem}{infinitive_ending}");
                if table.is_lemma(candidate.as_str()) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

/// Pronouns that attach to imperatives, infinitives and gerunds, longest
/// first so `contámelo` strips `melo`, not `lo`.
const ENCLITICS: [&str; 25] = [
    "melos", "melas", "telos", "telas", "selos", "selas", "noslo", "nosla",
    "melo", "mela", "telo", "tela", "selo", "sela", "les", "los", "las", "nos",
    "me", "te", "se", "le", "lo", "la", "os",
];

/// The closed class of irregular monosyllabic imperatives that take
/// clitics (`dímelo`, `hazlo`, `ponte`). Listed explicitly because the
/// ≥3-char base guard below deliberately blocks 2-char dictionary
/// lookups — that guard is what keeps diacritic pairs like `té`/`te`
/// untouchable — and this set is the only legitimate traffic behind it.
/// `ve` is deliberately absent: it is imperative of both `ir` and `ver`,
/// and a wrong pick is worse than no pick.
const MONO_IMPERATIVES: [(&str, &str); 7] = [
    ("di", "decir"),
    ("da", "dar"),
    ("haz", "hacer"),
    ("pon", "poner"),
    ("sal", "salir"),
    ("ten", "tener"),
    ("ven", "venir"),
];

/// `decime` → `decir`, `siéntelo` → `sentir`, `mirándote` → `mirar`,
/// `oírme` → `oír`, `dímelo` → `decir`.
///
/// The base left after removing the pronoun(s) must itself resolve, in
/// TWO passes over every clitic split:
///
/// 1. as a verb FORM — dictionary lookup (as-spelled first, then with
///    acute accents dropped: enclisis ADDS a written accent, `siente` +
///    `lo` = `siéntelo`), the imperative rules, or the monosyllabic
///    imperative map;
/// 2. only if no split yields a form: as a bare LEMMA (infinitive +
///    clitic — `oírme`, `hacerlo` — the dataset lists infinitives as
///    lemmas but not always as forms).
///
/// The lemma pass runs second because a wrong split can land on a real
/// short noun — `sién|telo` de-accents to `sien` (temple) — and the
/// form-based reading of the RIGHT split (`siénte|lo` → `siente`) must
/// always win over such a coincidence. Anything unresolved falls through
/// unchanged, so names (`lupe`, `fede`) can never be mangled.
fn enclitic_stripped(lower: &str) -> Option<String> {
    let table = table();
    for lemma_pass in [false, true] {
        for suffix in ENCLITICS {
            let Some(base) = lower.strip_suffix(suffix) else {
                continue;
            };
            let deaccented = strip_acutes(base);
            for candidate in [base, deaccented.as_str()] {
                if candidate.chars().count() >= 3 {
                    if lemma_pass {
                        if table.is_lemma(candidate) {
                            return Some(candidate.to_string());
                        }
                    } else {
                        if let Some(lemma) = table.lemma_of(candidate) {
                            return Some(lemma.to_string());
                        }
                        if let Some(lemma) = voseo_imperative(candidate, true) {
                            return Some(lemma);
                        }
                    }
                } else if !lemma_pass {
                    if let Some((_, lemma)) = MONO_IMPERATIVES
                        .iter()
                        .find(|(form, _)| *form == candidate)
                    {
                        return Some((*lemma).to_string());
                    }
                }
                if deaccented == base {
                    break; // no accent to drop — same candidate twice
                }
            }
        }
    }
    None
}

/// á→a, é→e, í→i, ó→o, ú→u; everything else (ü, ñ) untouched.
fn strip_acutes(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'á' => 'a',
            'é' => 'e',
            'í' => 'i',
            'ó' => 'o',
            'ú' => 'u',
            other => other,
        })
        .collect()
}

/// Structural function words: articles, pronouns, prepositions,
/// conjunctions, and the ser/estar/haber cores. Lowercase.
///
/// **Deliberately NOT a frequency list.** This filter runs at INGEST — a
/// dropped token never becomes a `TokenEncounter` at all — so unlike
/// lemmatization, which is re-derived at read time, anything excluded here
/// is excluded from history permanently and unrecoverably. The bar for
/// membership is therefore "glossing this would be noise for every learner
/// forever", not "this word is common".
///
/// Words REMOVED after the founder found `más` unglossable, untrackable
/// and absent from the word list: `más`, `bien`, `muy`, `también`,
/// `tampoco`, `algo`, `así`, `aunque`, `según`. Those are lexical items on
/// any A1 wordlist, not grammatical glue — a beginner has to learn them,
/// and they self-resolve once learned because the gloss threshold reads
/// the scheduler's proficiency. A hardcoded list pre-empting that decision
/// was the bug.
///
/// Kept in sync with the extension's `SPANISH_STOPWORDS` mirror
/// (asbplayer `extension/src/savi/gloss.ts`), which must never gloss a
/// word this list makes unreviewable.
const STOPWORDS: &[&str] = &[
    "a", "al", "ante", "aquel", "aquella", "aquello", "aqui", "aquí", "bajo",
    "como", "cómo", "con", "contra", "cual", "cuál", "cuando", "cuándo", "de",
    "del", "desde", "donde", "dónde", "e", "el", "él", "ella", "ellas",
    "ellos", "en", "entre", "era", "eran", "eres", "es", "esa", "ese", "eso",
    "esta", "está", "estaba", "estamos", "están", "estar", "estas", "este",
    "esto", "estos", "estoy", "fue", "fueron", "ha", "haber", "había", "han",
    "has", "hasta", "hay", "he", "la", "las", "le", "les", "lo", "los", "me",
    "mi", "mis", "ni", "no", "nos", "nosotros", "nuestra", "nuestro", "o",
    "os", "para", "pero", "por", "porque", "pues", "que", "qué", "quien",
    "quién", "se", "ser", "si", "sí", "sido", "sin", "sobre", "somos", "son",
    "soy", "su", "sus", "te", "tras", "tu", "tú", "tus", "u", "un", "una",
    "unas", "unos", "usted", "ustedes", "vosotros", "y", "ya", "yo",
];

fn stopwords() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| STOPWORDS.iter().copied().collect())
}

impl Analyzer for EsAnalyzer {
    fn lang(&self) -> &'static str {
        "es"
    }

    fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
        dict_backed::analyze(spec(), table(), text)
    }
}
