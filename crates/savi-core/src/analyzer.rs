//! Per-language analyzers: surface text → lemma-resolved tokens.
//!
//! The trait and token types always compile; concrete analyzers are
//! feature-gated so Leon's fast `cargo test -p savi-core` loop stays light.
//! Japanese (`ja` feature) embeds lindera + IPADIC — pure Rust, dictionary
//! compiled into the binary, no external runtime (decided in the
//! 2026-06-10 lemmatization spike; see docs/immersion-loop-design.md).
//!
//! The synthesis noise policy lives HERE as `AnalyzedToken::is_reportable`:
//! per-language POS knowledge stays with the analyzer so synthesis and
//! heard-event fan-out remain language-agnostic.

/// One analyzed token. `lemma` is the dictionary form; `reading` is the
/// analyzer's pronunciation (IPADIC: katakana yomi) when available.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzedToken {
    pub surface: String,
    pub lemma: String,
    /// Top-level POS in the analyzer's native tagset (e.g. 名詞, 動詞).
    pub pos: String,
    /// First POS subdivision (e.g. 固有名詞, 自立, 非自立).
    pub pos_sub: String,
    pub reading: Option<String>,
}

impl AnalyzedToken {
    /// Noise policy: should this token surface in synthesis reports and
    /// heard-event fan-out? Function words, proper nouns, numerals,
    /// suffixes, non-independent verbs/adjectives, interjections, fillers,
    /// and symbols are dropped — they would drown the report in tokens
    /// nobody mines (design doc, Milestone 1 step 4).
    pub fn is_reportable(&self) -> bool {
        match self.pos.as_str() {
            "名詞" => !matches!(
                self.pos_sub.as_str(),
                "固有名詞" | "数" | "非自立" | "接尾" | "代名詞" | "特殊"
            ),
            "動詞" | "形容詞" => self.pos_sub == "自立",
            "副詞" => true,
            // The universal tagset for analyzers without a real POS tagger
            // (e.g. Spanish): the analyzer already decided content vs noise.
            "content" => true,
            // 助詞/助動詞 (function words), 感動詞 (interjections), 記号
            // (symbols), 接続詞, 連体詞, フィラー, その他 — all noise; ditto
            // the universal "function" tag.
            _ => false,
        }
    }
}

/// A per-language analyzer. Implementations are chosen per language at
/// daemon startup — no fake-generic layer (both founders' docs agree).
pub trait Analyzer: Send + Sync {
    fn lang(&self) -> &'static str;
    fn analyze(&self, text: &str) -> Vec<AnalyzedToken>;

    /// Lemmas that should count as exposures / report candidates.
    fn reportable_lemmas(&self, text: &str) -> Vec<AnalyzedToken> {
        self.analyze(text)
            .into_iter()
            .filter(AnalyzedToken::is_reportable)
            .collect()
    }
}

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// Lazily builds and caches per-language analyzers. Building one is expensive —
/// the Japanese analyzer embeds a ~50 MB dictionary — so a language's analyzer
/// is built only the FIRST time it's actually needed. A Spanish-only user never
/// pays to load Japanese. Cheap to construct, `Send + Sync`, shared app-wide.
#[derive(Default)]
pub struct AnalyzerRegistry {
    // `None` caches "this language has no analyzer" so we don't retry the build.
    cache: Mutex<HashMap<String, Option<Arc<dyn Analyzer>>>>,
}

impl AnalyzerRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Pre-seed an analyzer for a language — for tests, or to register one the
    /// built-in factory doesn't know about.
    pub fn preload(&self, lang: &str, analyzer: Arc<dyn Analyzer>) {
        self.cache.lock().unwrap().insert(lang.to_string(), Some(analyzer));
    }

    /// The analyzer for a language, built and cached on first use; `None` if
    /// no analyzer exists for it.
    pub fn get(&self, lang: &str) -> Option<Arc<dyn Analyzer>> {
        let mut cache = self.cache.lock().unwrap();
        if let Some(found) = cache.get(lang) {
            return found.clone();
        }
        let built = build_analyzer(lang);
        cache.insert(lang.to_string(), built.clone());
        built
    }
}

/// The built-in analyzer factory: which languages savi-core can analyze, and
/// the only place a language analyzer is constructed.
fn build_analyzer(lang: &str) -> Option<Arc<dyn Analyzer>> {
    match lang {
        #[cfg(feature = "ja")]
        "ja" => JaAnalyzer::new().ok().map(|a| Arc::new(a) as Arc<dyn Analyzer>),
        // Spanish is a first dogfood language (Leon). No feature gate: the
        // analyzer is a few KB of stopwords, not a 50 MB dictionary.
        "es" => Some(Arc::new(es::EsAnalyzer) as Arc<dyn Analyzer>),
        // English exists for ambient exposure: system audio whose detected
        // language is English still counts as (English) word exposure.
        "en" => Some(Arc::new(en::EnAnalyzer) as Arc<dyn Analyzer>),
        _ => None,
    }
}

pub use en::EnAnalyzer;
pub use es::EsAnalyzer;

mod es {
    use super::{AnalyzedToken, Analyzer};
    use std::collections::{HashMap, HashSet};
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
    /// ordering. `crate::frequency` breaks those ties (see `disambiguate`) —
    /// the two files are read together, but stay separately licensed and
    /// separately attributed, and neither is modified or redistributed as a
    /// derived database.
    pub struct EsAnalyzer;

    struct LemmaTable {
        /// form (lowercase) → lemma. Ambiguous forms — 5,877 of them — are
        /// resolved by frequency at load time; see `disambiguate`.
        by_form: HashMap<&'static str, &'static str>,
        /// Every lemma in the dataset — validates the voseo fallback so it
        /// can never invent a non-word ("andrés" must not become "andrer").
        lemmas: HashSet<&'static str>,
    }

    /// Rank of the most common member of a lemma's inflectional family,
    /// **ignoring `excluding`**.
    ///
    /// Estimating how common a lemma is by looking up the lemma STRING is
    /// wrong: the vendored list ranks surface forms, and a Spanish infinitive
    /// is written far less often than its own conjugations, so `pasar` scores
    /// worse than `pasa` and the raisin wins. Scoring the family instead
    /// measures the lemma.
    ///
    /// `excluding` is the ambiguous form being resolved. It belongs to EVERY
    /// candidate's family by definition, so leaving it in ties every candidate
    /// at its rank and the comparison decides nothing. Removing it asks the
    /// question that actually discriminates: *setting this one form aside, how
    /// much of the language does each candidate account for?* A junk verb like
    /// `cuartar`, whose entire attested family is the ordinals it shares with
    /// `cuarto`, scores nothing once the shared form is gone.
    fn family_rank(
        family: &HashMap<&'static str, Vec<&'static str>>,
        lemma: &str,
        excluding: &str,
    ) -> u32 {
        // The citation form is scored by its OWN rank. Excluding it here would
        // be incoherent: for `mano`, the form under test *is* the lemma, so
        // dropping it discards the only evidence the candidate has and hands
        // the word to `manar`.
        if lemma == excluding {
            return crate::frequency::es_rank(lemma).unwrap_or(u32::MAX);
        }
        let mut best = crate::frequency::es_rank(lemma);
        for form in family.get(lemma).map(Vec::as_slice).unwrap_or_default() {
            if *form == excluding {
                continue;
            }
            let rank = crate::frequency::es_rank(form);
            best = match (best, rank) {
                (Some(b), Some(r)) => Some(b.min(r)),
                (b, r) => b.or(r),
            };
        }
        best.unwrap_or(u32::MAX)
    }

    /// Pick one lemma for a form the dataset maps to several.
    ///
    /// The dataset offers no ordering, and the loader used to keep whichever
    /// line came first. Because the file is sorted by lemma, "first" meant
    /// "alphabetically earliest" — which is not a rule at all, and landed
    /// systematically on rare verbs: `mía` became `miar` (to meow) rather than
    /// `mío`, `amiga` became `amigar`, `era` became `erar`. Those lemmas then
    /// entered the learner's word list as words they had never met, and FSRS
    /// happily scheduled reviews for them.
    ///
    /// Three rules, in order:
    ///
    /// 1. **A form that is itself a citation form is its own lemma**, scored by
    ///    its own rank. `idea` is a noun before it is "he devises"; `mano` is a
    ///    hand, not a conjugation of `manar`.
    /// 2. **Never lemmatize a word to a digit.** The dataset maps ordinals to
    ///    numerals (`primera` → `1`, `segundo` → `2`), which is defensible for
    ///    a parser and useless for a learner reading a word list.
    /// 3. **Prefer a lemma the learner can actually track.** When one reading
    ///    is a function word and another is not, the function word erases the
    ///    encounter — `fuimos` resolving to `ser` rather than `ir` means the
    ///    extension glosses it and nothing reviewable ever exists, the
    ///    dead-end `glossable_words_are_always_reviewable_words` guards. Same
    ///    spirit as rule 2: a candidate that cannot be learned loses to one
    ///    that can. It also happens to fix `sé`, where raw frequency prefers
    ///    `ser` over the correct `saber`.
    /// 4. **Otherwise the most frequent family wins** (`family_rank`), then
    ///    the better-attested lemma, then a deterministic tiebreak.
    ///
    /// What it does NOT do is resolve genuine syncretism. `fue` really is both
    /// `ser` and `ir`; `di` is both `dar` and `decir`. One lemma per form is a
    /// modelling choice, and no lexical rule recovers the reading — that needs
    /// the sentence. The goal here is narrower and achievable: never show the
    /// learner a word that was not one of the plausible readings of what they
    /// actually heard. Ambiguity that resolves to `ver` instead of `venir` is
    /// a coverage loss; `miar` was a correctness bug.
    fn disambiguate(
        form: &'static str,
        candidates: &[&'static str],
        lemmas: &HashSet<&'static str>,
        family: &HashMap<&'static str, Vec<&'static str>>,
    ) -> &'static str {
        let mut pool: Vec<&'static str> = candidates.to_vec();
        // Rule 1 — the citation form joins the race.
        if lemmas.contains(form) && !pool.contains(&form) {
            pool.push(form);
        }
        // Rule 2 — digits lose to any real word.
        if pool.iter().any(|c| !is_numeric(c)) {
            pool.retain(|c| !is_numeric(c));
        }
        // Rule 3 — a trackable lemma beats a function word.
        let stop = stopwords();
        if pool.iter().any(|c| !stop.contains(c)) {
            pool.retain(|c| !stop.contains(c));
        }
        // Rule 4 — most frequent family, then the better-attested lemma.
        //
        // The second key matters more than it looks: two candidates routinely
        // tie on family rank because they SHARE the form that earned it —
        // `miar` conjugates to `mío`, so it inherits the possessive's rank and
        // ties with `mío` itself. Asking which candidate is attested in its own
        // right breaks that tie towards the real word. Character count and
        // alphabetical order come last, purely for determinism (byte length
        // would be wrong here — `mío` is 3 characters and 4 bytes).
        pool.into_iter()
            .min_by_key(|c| {
                (
                    family_rank(family, c, form),
                    crate::frequency::es_rank(c).unwrap_or(u32::MAX),
                    c.chars().count(),
                    *c,
                )
            })
            .unwrap_or(candidates[0])
    }

    fn is_numeric(s: &str) -> bool {
        !s.is_empty() && s.chars().all(|c| c.is_ascii_digit())
    }

    fn lemma_table() -> &'static LemmaTable {
        static TABLE: OnceLock<LemmaTable> = OnceLock::new();
        TABLE.get_or_init(|| {
            let raw = include_str!("../data/lemmatization-es.txt");
            let mut by_form = HashMap::with_capacity(510_000);
            let mut lemmas = HashSet::with_capacity(90_000);
            // form → every lemma claiming it. Only populated for forms that
            // actually collide (~1.2%), so this stays small.
            let mut ambiguous: HashMap<&'static str, Vec<&'static str>> = HashMap::new();
            // lemma → its forms. Needed to score a family; built only for the
            // lemmas that compete for an ambiguous form, in a second pass.
            let mut family: HashMap<&'static str, Vec<&'static str>> = HashMap::new();

            for line in raw.lines() {
                let line = line.trim_start_matches('\u{feff}').trim_end_matches('\r');
                let Some((lemma, form)) = line.split_once('\t') else { continue };
                if lemma.is_empty() || form.is_empty() {
                    continue;
                }
                lemmas.insert(lemma);
                match by_form.entry(form) {
                    std::collections::hash_map::Entry::Vacant(slot) => {
                        slot.insert(lemma);
                    }
                    std::collections::hash_map::Entry::Occupied(slot) => {
                        let first = *slot.get();
                        if first == lemma {
                            continue;
                        }
                        let seen = ambiguous.entry(form).or_insert_with(|| vec![first]);
                        if !seen.contains(&lemma) {
                            seen.push(lemma);
                        }
                    }
                }
            }

            // A form that is ALSO a lemma in its own right must compete for
            // itself, even when nothing else claimed it twice.
            //
            // The dataset lists `lemma <TAB> form` and does NOT include identity
            // pairs for every noun. So `casa` appears exactly once in the whole
            // file — as a form of `casar` — while the noun `casa` exists only as
            // the lemma of `casas`. One claimant means no collision, no entry in
            // `ambiguous`, and `disambiguate` never runs: the 90th commonest
            // word in Spanish was filed under `casar` (rank 2631). Same for
            // `discurso` → `discursar` and `llama` → `llamar`.
            //
            // The visible damage is a vocabulary split by NUMBER — singular
            // lands on the verb, plural on the noun, and one word becomes two
            // entries — plus gloss decisions made against the wrong lemma.
            //
            // `disambiguate`'s Rule 1 already handles this ("the citation form
            // joins the race"); it was simply never reached. Registering these
            // as contested is all that is needed — the scoring below then picks
            // `casa` (rank 90) over `casar`'s family (287, via `caso`), and
            // `discurso` (2195) over `discursar` (absent from the list).
            for (form, current) in
                by_form.iter().map(|(f, l)| (*f, *l)).collect::<Vec<(&str, &str)>>()
            {
                if current != form && lemmas.contains(form) {
                    ambiguous.entry(form).or_insert_with(|| vec![current]);
                }
            }

            // Second pass: collect the inflectional families of the competing
            // lemmas only. Scoring needs every form of a candidate, which the
            // first pass discarded (it keys by form, not by lemma).
            let contenders: HashSet<&'static str> =
                ambiguous.values().flat_map(|v| v.iter().copied()).collect();
            if !contenders.is_empty() {
                for line in raw.lines() {
                    let line = line.trim_start_matches('\u{feff}').trim_end_matches('\r');
                    let Some((lemma, form)) = line.split_once('\t') else { continue };
                    if contenders.contains(lemma) {
                        family.entry(lemma).or_default().push(form);
                    }
                }
            }

            for (form, candidates) in &ambiguous {
                let winner = disambiguate(form, candidates, &lemmas, &family);
                by_form.insert(form, winner);
            }

            LemmaTable { by_form, lemmas }
        })
    }

    /// The lemma for a lowercased surface: dictionary first; then the
    /// Rioplatense voseo present tense, which the dataset lacks (hablás →
    /// hablar, entendés → entender — stem + ar/er/ir, accepted only when
    /// that infinitive is a known lemma); else the surface itself.
    fn lemmatize(lower: &str) -> String {
        let table = lemma_table();
        if let Some(lemma) = table.by_form.get(lower) {
            return (*lemma).to_string();
        }
        // Rioplatense voseo, PRESENT tense: entendés → entender.
        for (suffix, infinitive_ending) in [("ás", "ar"), ("és", "er"), ("ís", "ir")] {
            if let Some(stem) = lower.strip_suffix(suffix) {
                if stem.chars().count() >= 2 {
                    let candidate = format!("{stem}{infinitive_ending}");
                    if table.lemmas.contains(candidate.as_str()) {
                        return candidate;
                    }
                }
            }
        }
        // Voseo IMPERATIVE (tomá → tomar) and enclitic pronouns (decime →
        // decir, siéntelo → sentir) — the other Rioplatense shapes the
        // dataset lacks. A real Argentine season put dozens of these on the
        // off-list tail as their own junk lemmas (SV-30). Both rules are
        // dictionary-validated like the present-tense one, so neither can
        // invent a non-word.
        if let Some(lemma) = voseo_imperative(lower, false) {
            return lemma;
        }
        if let Some(lemma) = enclitic_stripped(lower) {
            return lemma;
        }
        lower.to_string()
    }

    /// Vos imperative: stem + stressed final vowel (`tomá`, `vendé`, `decí`)
    /// → stem + r, accepted only when that infinitive is a known lemma.
    ///
    /// `bare_vowels` additionally tries unaccented finals — ONLY safe after
    /// enclitic stripping, where the written accent legitimately disappears
    /// (`decime` → base `deci` → `decir`). A standalone unknown ending in a
    /// plain vowel is usually a name or loanword, not an imperative.
    fn voseo_imperative(lower: &str, bare_vowels: bool) -> Option<String> {
        let table = lemma_table();
        const ACCENTED: [(&str, &str); 3] = [("á", "ar"), ("é", "er"), ("í", "ir")];
        const BARE: [(&str, &str); 3] = [("a", "ar"), ("e", "er"), ("i", "ir")];
        let pairs: &[(&str, &str)] =
            if bare_vowels { &[ACCENTED[0], ACCENTED[1], ACCENTED[2], BARE[0], BARE[1], BARE[2]] } else { &ACCENTED };
        for (suffix, infinitive_ending) in pairs {
            if let Some(stem) = lower.strip_suffix(suffix) {
                if stem.chars().count() >= 2 {
                    let candidate = format!("{stem}{infinitive_ending}");
                    if table.lemmas.contains(candidate.as_str()) {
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
        "melos", "melas", "telos", "telas", "selos", "selas", "noslo", "nosla", "melo", "mela",
        "telo", "tela", "selo", "sela", "les", "los", "las", "nos", "me", "te", "se", "le", "lo",
        "la", "os",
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
        let table = lemma_table();
        for lemma_pass in [false, true] {
            for suffix in ENCLITICS {
                let Some(base) = lower.strip_suffix(suffix) else { continue };
                let deaccented = strip_acutes(base);
                for candidate in [base, deaccented.as_str()] {
                    if candidate.chars().count() >= 3 {
                        if lemma_pass {
                            if table.lemmas.contains(candidate) {
                                return Some(candidate.to_string());
                            }
                        } else {
                            if let Some(lemma) = table.by_form.get(candidate) {
                                return Some((*lemma).to_string());
                            }
                            if let Some(lemma) = voseo_imperative(candidate, true) {
                                return Some(lemma);
                            }
                        }
                    } else if !lemma_pass {
                        if let Some((_, lemma)) =
                            MONO_IMPERATIVES.iter().find(|(form, _)| *form == candidate)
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
        "a", "al", "ante", "aquel", "aquella", "aquello", "aqui", "aquí",
        "bajo", "como", "cómo", "con", "contra", "cual", "cuál", "cuando",
        "cuándo", "de", "del", "desde", "donde", "dónde", "e", "el", "él", "ella", "ellas",
        "ellos", "en", "entre", "era", "eran", "eres", "es", "esa", "ese", "eso", "esta",
        "está", "estaba", "estamos", "están", "estar", "estas", "este", "esto", "estos",
        "estoy", "fue", "fueron", "ha", "haber", "había", "han", "has", "hasta", "hay",
        "he", "la", "las", "le", "les", "lo", "los", "me", "mi", "mis",
        "ni", "no", "nos", "nosotros", "nuestra", "nuestro", "o", "os", "para", "pero",
        "por", "porque", "pues", "que", "qué", "quien", "quién", "se", "ser",
        "si", "sí", "sido", "sin", "sobre", "somos", "son", "soy", "su", "sus",
        "te", "tras", "tu", "tú", "tus", "u", "un", "una", "unas", "unos",
        "usted", "ustedes", "vosotros", "y", "ya", "yo",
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
            // Words are runs of alphabetic chars (covers á é í ó ú ü ñ).
            // Digits/punctuation split and are never emitted as tokens.
            text.split(|c: char| !c.is_alphabetic())
                .filter(|w| !w.is_empty())
                .map(|surface| {
                    let lower = surface.to_lowercase();
                    let lemma = lemmatize(&lower);
                    // Noise on surface OR lemma: conjugated forms of function
                    // words (`fuiste` → `ser`) filter like their lemma does.
                    let noise = lower.chars().count() < 2
                        || stopwords().contains(lower.as_str())
                        || stopwords().contains(lemma.as_str());
                    AnalyzedToken {
                        surface: surface.to_string(),
                        pos: if noise { "function" } else { "content" }.to_string(),
                        pos_sub: String::new(),
                        reading: None,
                        lemma,
                    }
                })
                .collect()
        }
    }
}

mod en {
    use super::{AnalyzedToken, Analyzer};
    use std::collections::HashSet;
    use std::sync::OnceLock;

    /// English analyzer, the same deliberately-simple shape as [`super::es`]:
    /// alphabetic-run tokenization, lowercase surface as the lemma, and a
    /// function-word stoplist as the noise policy. Exists so ambient audio
    /// detected as English stores English exposure.
    pub struct EnAnalyzer;

    /// Function words: articles, pronouns, prepositions, conjunctions,
    /// auxiliaries, and grammar adverbs. Lowercase.
    const STOPWORDS: &[&str] = &[
        "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "as", "at",
        "be", "because", "been", "before", "being", "but", "by", "can", "could", "did",
        "do", "does", "doing", "down", "for", "from", "had", "has", "have", "having",
        "he", "her", "here", "hers", "him", "his", "how", "i", "if", "in", "into", "is",
        "it", "its", "just", "me", "mine", "more", "most", "my", "no", "not", "now",
        "of", "off", "on", "only", "or", "other", "our", "ours", "out", "over", "own",
        "she", "should", "so", "some", "such", "than", "that", "the", "their", "theirs",
        "them", "then", "there", "these", "they", "this", "those", "through", "to",
        "too", "under", "until", "up", "very", "was", "we", "were", "what", "when",
        "where", "which", "while", "who", "whom", "why", "will", "with", "would",
        "you", "your", "yours",
    ];

    fn stopwords() -> &'static HashSet<&'static str> {
        static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
        SET.get_or_init(|| STOPWORDS.iter().copied().collect())
    }

    impl Analyzer for EnAnalyzer {
        fn lang(&self) -> &'static str {
            "en"
        }

        fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
            text.split(|c: char| !c.is_alphabetic())
                .filter(|w| !w.is_empty())
                .map(|surface| {
                    let lemma = surface.to_lowercase();
                    let noise = lemma.chars().count() < 2 || stopwords().contains(lemma.as_str());
                    AnalyzedToken {
                        surface: surface.to_string(),
                        pos: if noise { "function" } else { "content" }.to_string(),
                        pos_sub: String::new(),
                        reading: None,
                        lemma,
                    }
                })
                .collect()
        }
    }
}

#[cfg(feature = "ja")]
pub use ja::JaAnalyzer;

#[cfg(feature = "ja")]
mod ja {
    use super::{AnalyzedToken, Analyzer};
    use lindera::dictionary::{load_embedded_dictionary, DictionaryKind};
    use lindera::mode::Mode;
    use lindera::segmenter::Segmenter;
    use lindera::tokenizer::Tokenizer;

    /// Japanese analyzer: lindera + embedded IPADIC.
    ///
    /// IPADIC detail layout: [POS, sub1, sub2, sub3, conj_type, conj_form,
    /// base form, reading, pronunciation]. Construction loads the embedded
    /// dictionary (~50 MB in-binary) — build one and share it.
    pub struct JaAnalyzer {
        tokenizer: Tokenizer,
    }

    impl JaAnalyzer {
        pub fn new() -> Result<Self, lindera::error::LinderaError> {
            let dictionary = load_embedded_dictionary(DictionaryKind::IPADIC)?;
            let segmenter = Segmenter::new(Mode::Normal, dictionary, None);
            Ok(Self { tokenizer: Tokenizer::new(segmenter) })
        }
    }

    impl Analyzer for JaAnalyzer {
        fn lang(&self) -> &'static str {
            "ja"
        }

        fn analyze(&self, text: &str) -> Vec<AnalyzedToken> {
            let Ok(mut tokens) = self.tokenizer.tokenize(text) else {
                return Vec::new();
            };
            tokens
                .iter_mut()
                .map(|token| {
                    let surface = token.surface.to_string();
                    let details: Vec<String> =
                        token.details().iter().map(|d| d.to_string()).collect();
                    let get = |i: usize| details.get(i).map(String::as_str).unwrap_or("*");
                    let lemma = match get(6) {
                        "*" | "" => surface.clone(),
                        base => base.to_string(),
                    };
                    let reading = match get(7) {
                        "*" | "" => None,
                        r => Some(r.to_string()),
                    };
                    AnalyzedToken {
                        lemma,
                        pos: get(0).to_string(),
                        pos_sub: get(1).to_string(),
                        reading,
                        surface,
                    }
                })
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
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
        assert_eq!(lemmas, vec!["la", "niño", "comer", "manzana", "rápidamente"]);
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
        assert_eq!(lemma_of("casa"), "casa", "rank 90, was filed under `casar` (2631)");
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
        for (form, lemma) in
            [("tomá", "tomar"), ("esperá", "esperar"), ("dejá", "dejar"), ("decí", "decir")]
        {
            assert_eq!(EsAnalyzer.reportable_lemmas(form)[0].lemma, lemma, "{form}");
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
            assert_eq!(EsAnalyzer.reportable_lemmas(form)[0].lemma, lemma, "{form}");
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
            "mía", "amiga", "pasa", "idea", "primera", "vino", "fue", "di", "ven", "media",
        ];
        for word in probes {
            let first = EsAnalyzer.analyze(word)[0].lemma.clone();
            for _ in 0..3 {
                assert_eq!(EsAnalyzer.analyze(word)[0].lemma, first, "{word} resolved unstably");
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
        for (form, readings) in [("fue", ["ser", "ir"]), ("di", ["dar", "decir"]), ("ven", ["venir", "ver"])] {
            let got = EsAnalyzer.analyze(form)[0].lemma.clone();
            assert!(readings.contains(&got.as_str()), "{form} → {got}, not one of {readings:?}");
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
        for word in ["más", "bien", "muy", "también", "tampoco", "algo", "así", "aunque", "según"] {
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
            EsAnalyzer.reportable_lemmas(text).into_iter().map(|t| t.lemma).collect()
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
        let tokens = EnAnalyzer.reportable_lemmas("The quick fox is running through the garden");
        let surfaces: Vec<&str> = tokens.iter().map(|t| t.surface.as_str()).collect();
        assert_eq!(surfaces, vec!["quick", "fox", "running", "garden"]);
        assert!(tokens.iter().all(|t| t.pos == "content"));
        assert_eq!(tokens[2].lemma, "running"); // lowercase surface as lemma
    }

    #[test]
    fn en_registry_builds_lazily() {
        let reg = AnalyzerRegistry::new();
        assert_eq!(reg.get("en").map(|a| a.lang()), Some("en"));
    }
}

#[cfg(all(test, feature = "ja"))]
mod ja_tests {
    use super::*;

    fn analyzer() -> JaAnalyzer {
        JaAnalyzer::new().expect("embedded IPADIC loads")
    }

    #[test]
    fn registry_builds_japanese_lazily_on_first_get() {
        let reg = AnalyzerRegistry::new();
        // Nothing is loaded until asked; the first get for "ja" builds it.
        let ja = reg.get("ja").expect("ja analyzer builds lazily");
        assert_eq!(ja.lang(), "ja");
        // Cached afterwards — a second get resolves from the cache.
        assert!(reg.get("ja").is_some());
    }

    #[test]
    fn conjugated_verbs_fold_to_dictionary_form() {
        let a = analyzer();
        let lemmas: Vec<String> =
            a.analyze("昨日友達とラーメンを食べた").into_iter().map(|t| t.lemma).collect();
        assert!(lemmas.contains(&"食べる".to_string()), "lemmas: {lemmas:?}");
    }

    #[test]
    fn readings_come_back_in_katakana() {
        let a = analyzer();
        let tokens = a.analyze("容疑者は黙秘を続けています");
        let mokuhi = tokens.iter().find(|t| t.lemma == "黙秘").expect("黙秘 found");
        assert_eq!(mokuhi.reading.as_deref(), Some("モクヒ"));
    }

    #[test]
    fn reportable_lemmas_apply_noise_policy_end_to_end() {
        let a = analyzer();
        // 東京 is a proper noun (dropped); 行く is a content verb (kept);
        // に/た are function words (dropped).
        let lemmas: Vec<String> =
            a.reportable_lemmas("東京に行った").into_iter().map(|t| t.lemma).collect();
        assert_eq!(lemmas, vec!["行く".to_string()], "got: {lemmas:?}");
    }

    #[test]
    fn auxiliary_chain_drops_non_independent_verbs() {
        let a = analyzer();
        // 続けています: keep 続ける (自立), drop いる (非自立) + ます (助動詞).
        let lemmas: Vec<String> =
            a.reportable_lemmas("容疑者は黙秘を続けています").into_iter().map(|t| t.lemma).collect();
        assert!(lemmas.contains(&"続ける".to_string()), "got: {lemmas:?}");
        assert!(!lemmas.contains(&"いる".to_string()), "got: {lemmas:?}");
        // 容疑 and 黙秘 are content nouns and must survive; 者 is a suffix.
        assert!(lemmas.contains(&"黙秘".to_string()), "got: {lemmas:?}");
        assert!(!lemmas.contains(&"者".to_string()), "got: {lemmas:?}");
    }
}
