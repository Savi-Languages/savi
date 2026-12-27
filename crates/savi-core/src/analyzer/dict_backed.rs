//! The dictionary-backed analyzer shared by Spanish, French and German.
//!
//! All three ship the same shape of data — a vendored `lemma<TAB>form` table
//! from michmech/lemmatization-lists, plus a vendored surface-frequency list
//! from hermitdave/FrequencyWords — and want the same treatment: tokenize on
//! runs of letters, lowercase, look the form up, and resolve the forms the
//! table maps to more than one lemma by asking which candidate accounts for
//! more of the language.
//!
//! Extracted from `mod es` in 0.47.0, when French and German arrived. Nothing
//! here is Spanish-specific: what *is* Spanish-specific (voseo, enclitic
//! pronouns, the acute-stripping that undoes enclisis) stays in `mod es` and
//! reaches this module only through [`Spec::fallback`].
//!
//! Adding a language is a [`Spec`] plus a stopword list. It is deliberately
//! NOT a fake-generic layer over languages that need real morphology —
//! Japanese has its own analyzer (lindera + IPADIC) precisely because a
//! form→lemma table cannot segment it.

use std::collections::{HashMap, HashSet};

use super::AnalyzedToken;

/// Everything that differs between the dictionary-backed languages.
pub(super) struct Spec {
    pub lang: &'static str,
    /// The vendored `lemma<TAB>form` table, `include_str!`-ed by the language
    /// module so the data stays next to its attribution file.
    pub data: &'static str,
    /// Lowercase the table before parsing it.
    ///
    /// German capitalizes every noun, so ~22% of its table reads `Aal<TAB>Aale`
    /// while [`analyze`] looks up an already-lowercased surface — without this,
    /// every German noun would miss. Spanish (5 cased lines out of 497k) and
    /// French (49 of 224k) do not need it, and pay nothing.
    ///
    /// The fold happens HERE rather than in the vendored file on purpose: our
    /// copy stays byte-verbatim, which keeps ODbL share-alike dormant. See
    /// `docs/third-party-data.md`.
    pub fold_case: bool,
    pub stopwords: fn() -> &'static HashSet<&'static str>,
    /// Language-specific rules tried when the dictionary misses, before giving
    /// up and using the surface. `None` for languages whose table is enough.
    pub fallback: Option<fn(&str) -> Option<String>>,
}

pub(super) struct LemmaTable {
    /// form (lowercase) → lemma. Ambiguous forms are resolved by frequency at
    /// load time; see [`disambiguate`].
    by_form: HashMap<&'static str, &'static str>,
    /// Every lemma in the dataset — validates language fallbacks so they can
    /// never invent a non-word ("andrés" must not become "andrer").
    lemmas: HashSet<&'static str>,
}

impl LemmaTable {
    pub(super) fn lemma_of(&self, form: &str) -> Option<&'static str> {
        self.by_form.get(form).copied()
    }

    pub(super) fn is_lemma(&self, word: &str) -> bool {
        self.lemmas.contains(word)
    }
}

/// Rank of the most common member of a lemma's inflectional family,
/// **ignoring `excluding`**.
///
/// Estimating how common a lemma is by looking up the lemma STRING is wrong:
/// the vendored lists rank surface forms, and a Spanish infinitive is written
/// far less often than its own conjugations, so `pasar` scores worse than
/// `pasa` and the raisin wins. Scoring the family instead measures the lemma.
///
/// `excluding` is the ambiguous form being resolved. It belongs to EVERY
/// candidate's family by definition, so leaving it in ties every candidate at
/// its rank and the comparison decides nothing. Removing it asks the question
/// that actually discriminates: *setting this one form aside, how much of the
/// language does each candidate account for?* A junk verb like `cuartar`,
/// whose entire attested family is the ordinals it shares with `cuarto`,
/// scores nothing once the shared form is gone.
fn family_rank(
    lang: &str,
    family: &HashMap<&'static str, Vec<&'static str>>,
    lemma: &str,
    excluding: &str,
) -> u32 {
    // A candidate always keeps its OWN rank as evidence, even when the form
    // under test *is* the lemma (`mano`, `haus`) — dropping it there would
    // discard the only evidence a citation form has and hand the word to
    // `manar`.
    //
    // It also keeps the rest of its family, and that took German to notice.
    // This used to return early for the citation candidate, scoring it by its
    // bare rank while its rival got a whole family to draw on. Spanish nouns
    // barely inflect, so the asymmetry almost never decided anything. German
    // nouns decline: `Hause` (rank 249, from "zu Hause") is listed under BOTH
    // `Haus` and the rare verb `hausen`, so the verb could claim the noun's own
    // dative while the noun could not, and `Haus` → `hausen` split the word in
    // two exactly as `casa` → `casar` once did.
    //
    // Folding the family in can only ever LOWER a `min`, so this strictly
    // strengthens citation forms — the same direction rules 1–3 push, never
    // against them.
    let mut best = crate::frequency::rank(lang, lemma);
    for form in family.get(lemma).map(Vec::as_slice).unwrap_or_default() {
        if *form == excluding {
            continue;
        }
        let rank = crate::frequency::rank(lang, form);
        best = match (best, rank) {
            (Some(b), Some(r)) => Some(b.min(r)),
            (b, r) => b.or(r),
        };
    }
    best.unwrap_or(u32::MAX)
}

/// Pick one lemma for a form the dataset maps to several.
///
/// The dataset offers no ordering, and the loader used to keep whichever line
/// came first. Because the files are sorted by lemma, "first" meant
/// "alphabetically earliest" — which is not a rule at all, and landed
/// systematically on rare verbs: `mía` became `miar` (to meow) rather than
/// `mío`, `amiga` became `amigar`, `era` became `erar`. Those lemmas then
/// entered the learner's word list as words they had never met, and FSRS
/// happily scheduled reviews for them.
///
/// Four rules, in order:
///
/// 1. **A form that is itself a citation form is its own lemma**, scored by its
///    own rank. `idea` is a noun before it is "he devises"; `mano` is a hand,
///    not a conjugation of `manar`.
/// 2. **Never lemmatize a word to a digit.** The datasets map ordinals to
///    numerals (`primera` → `1`, `segundo` → `2`), which is defensible for a
///    parser and useless for a learner reading a word list.
/// 3. **Prefer a lemma the learner can actually track.** When one reading is a
///    function word and another is not, the function word erases the encounter
///    — `fuimos` resolving to `ser` rather than `ir` means the extension
///    glosses it and nothing reviewable ever exists, the dead-end
///    `glossable_words_are_always_reviewable_words` guards. Same spirit as rule
///    2: a candidate that cannot be learned loses to one that can. It also
///    happens to fix `sé`, where raw frequency prefers `ser` over the correct
///    `saber`.
/// 4. **Otherwise the most frequent family wins** (`family_rank`), then the
///    better-attested lemma, then a deterministic tiebreak.
///
/// What it does NOT do is resolve genuine syncretism. `fue` really is both
/// `ser` and `ir`; `di` is both `dar` and `decir`; German `sie` is both "she"
/// and "they" and, once case-folded, "you". One lemma per form is a modelling
/// choice, and no lexical rule recovers the reading — that needs the sentence.
/// The goal here is narrower and achievable: never show the learner a word that
/// was not one of the plausible readings of what they actually heard. Ambiguity
/// that resolves to `ver` instead of `venir` is a coverage loss; `miar` was a
/// correctness bug.
fn disambiguate(
    lang: &str,
    form: &'static str,
    candidates: &[&'static str],
    lemmas: &HashSet<&'static str>,
    family: &HashMap<&'static str, Vec<&'static str>>,
    stop: &HashSet<&'static str>,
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
    if pool.iter().any(|c| !stop.contains(c)) {
        pool.retain(|c| !stop.contains(c));
    }
    // Rule 4 — most frequent family, then the better-attested lemma.
    //
    // The second key matters more than it looks: two candidates routinely tie
    // on family rank because they SHARE the form that earned it — `miar`
    // conjugates to `mío`, so it inherits the possessive's rank and ties with
    // `mío` itself. Asking which candidate is attested in its own right breaks
    // that tie towards the real word. Character count and alphabetical order
    // come last, purely for determinism (byte length would be wrong here —
    // `mío` is 3 characters and 4 bytes).
    pool.into_iter()
        .min_by_key(|c| {
            (
                family_rank(lang, family, c, form),
                crate::frequency::rank(lang, c).unwrap_or(u32::MAX),
                c.chars().count(),
                *c,
            )
        })
        .unwrap_or(candidates[0])
}

fn is_numeric(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_digit())
}

/// Parse a vendored `lemma<TAB>form` table, resolving ambiguous forms.
///
/// Called once per language, behind the language module's `OnceLock`.
pub(super) fn load(spec: &Spec) -> LemmaTable {
    // Case folding allocates one lowercased copy of the table and leaks it.
    // That is not a leak in any meaningful sense: the table lives for the
    // process either way (it is `include_str!` data behind a `OnceLock`), and
    // leaking is what lets every entry below stay a zero-copy `&'static str`
    // slice instead of an owned String per form.
    let raw: &'static str = if spec.fold_case {
        Box::leak(spec.data.to_lowercase().into_boxed_str())
    } else {
        spec.data
    };

    let mut by_form: HashMap<&'static str, &'static str> =
        HashMap::with_capacity(510_000);
    let mut lemmas: HashSet<&'static str> = HashSet::with_capacity(90_000);
    // form → every lemma claiming it. Only populated for forms that actually
    // collide, so this stays small.
    let mut ambiguous: HashMap<&'static str, Vec<&'static str>> =
        HashMap::new();
    // lemma → its forms. Needed to score a family; built only for the lemmas
    // that compete for an ambiguous form, in a second pass.
    let mut family: HashMap<&'static str, Vec<&'static str>> = HashMap::new();

    for line in raw.lines() {
        let line = line.trim_start_matches('\u{feff}').trim_end_matches('\r');
        let Some((lemma, form)) = line.split_once('\t') else {
            continue;
        };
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

    // A form that is ALSO a lemma in its own right must compete for itself,
    // even when nothing else claimed it twice.
    //
    // The datasets list `lemma <TAB> form` and do NOT include identity pairs
    // for every noun. So `casa` appears exactly once in the whole Spanish file
    // — as a form of `casar` — while the noun `casa` exists only as the lemma
    // of `casas`. One claimant means no collision, no entry in `ambiguous`,
    // and `disambiguate` never runs: the 90th commonest word in Spanish was
    // filed under `casar` (rank 2631). Same for `discurso` → `discursar` and
    // `llama` → `llamar`.
    //
    // The visible damage is a vocabulary split by NUMBER — singular lands on
    // the verb, plural on the noun, and one word becomes two entries — plus
    // gloss decisions made against the wrong lemma.
    //
    // `disambiguate`'s Rule 1 already handles this ("the citation form joins
    // the race"); it was simply never reached. Registering these as contested
    // is all that is needed — the scoring below then picks `casa` (rank 90)
    // over `casar`'s family (287, via `caso`), and `discurso` (2195) over
    // `discursar` (absent from the list).
    for (form, current) in by_form
        .iter()
        .map(|(f, l)| (*f, *l))
        .collect::<Vec<(&str, &str)>>()
    {
        if current != form && lemmas.contains(form) {
            ambiguous.entry(form).or_insert_with(|| vec![current]);
        }
    }

    // Second pass: collect the inflectional families of the competing lemmas
    // only. Scoring needs every form of a candidate, which the first pass
    // discarded (it keys by form, not by lemma).
    let contenders: HashSet<&'static str> =
        ambiguous.values().flat_map(|v| v.iter().copied()).collect();
    if !contenders.is_empty() {
        for line in raw.lines() {
            let line =
                line.trim_start_matches('\u{feff}').trim_end_matches('\r');
            let Some((lemma, form)) = line.split_once('\t') else {
                continue;
            };
            if contenders.contains(lemma) {
                family.entry(lemma).or_default().push(form);
            }
        }
    }

    let stop = (spec.stopwords)();
    for (form, candidates) in &ambiguous {
        let winner =
            disambiguate(spec.lang, form, candidates, &lemmas, &family, stop);
        by_form.insert(form, winner);
    }

    LemmaTable { by_form, lemmas }
}

/// Dictionary first, then the language's own rules, then the surface itself.
fn lemmatize(spec: &Spec, table: &LemmaTable, lower: &str) -> String {
    if let Some(lemma) = table.lemma_of(lower) {
        return lemma.to_string();
    }
    if let Some(fallback) = spec.fallback {
        if let Some(lemma) = fallback(lower) {
            return lemma;
        }
    }
    lower.to_string()
}

/// The shared tokenize → lemmatize → noise-policy pass.
///
/// Words are runs of alphabetic characters, which covers every diacritic these
/// languages use (á é í ó ú ü ñ, à â ç è é ê ë î ï ô ù û, ä ö ü ß) and splits
/// on the apostrophe — so French elision (`l'homme`, `qu'il`) separates for
/// free. Digits and punctuation split and are never emitted as tokens.
///
/// Noise is decided on the surface OR the lemma, so conjugated forms of
/// function words (`fuiste` → `ser`) filter exactly like their lemma does.
pub(super) fn analyze(
    spec: &Spec,
    table: &LemmaTable,
    text: &str,
) -> Vec<AnalyzedToken> {
    let stop = (spec.stopwords)();
    text.split(|c: char| !c.is_alphabetic())
        .filter(|w| !w.is_empty())
        .map(|surface| {
            let lower = surface.to_lowercase();
            let lemma = lemmatize(spec, table, &lower);
            let noise = lower.chars().count() < 2
                || stop.contains(lower.as_str())
                || stop.contains(lemma.as_str());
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
