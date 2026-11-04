//! JP→EN dictionary lookup (JMdict), embedded in the binary via the `jmdict`
//! crate so hover/tap definitions work offline — no third-party extension.
//!
//! Behind the `dict` feature: the dataset is large, so the analyzer-only and
//! default `cargo test` loops don't pay for it. A `form → entries` index is
//! built once (lazily, or via [`warm`] at daemon startup); lookups are then a
//! single hash hit.

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::annotate::{contains_kanji, AnnotatedToken};

/// One sense (meaning group) of a dictionary entry.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictSense {
    /// Part-of-speech tags (e.g. "Noun", "Ichidan verb").
    pub pos: Vec<String>,
    /// English glosses for this sense.
    pub glosses: Vec<String>,
}

/// A dictionary entry whose kanji or reading matched the looked-up term.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictEntry {
    /// Kanji form(s); empty for kana-only words.
    pub kanji: Vec<String>,
    /// Kana reading(s).
    pub readings: Vec<String>,
    pub senses: Vec<DictSense>,
}

static INDEX: OnceLock<HashMap<&'static str, Vec<jmdict::Entry>>> =
    OnceLock::new();

/// Build (or fetch) the `surface form → entries` index over the embedded
/// dataset. Every kanji element and reading element becomes a key.
fn index() -> &'static HashMap<&'static str, Vec<jmdict::Entry>> {
    INDEX.get_or_init(|| {
        let mut map: HashMap<&'static str, Vec<jmdict::Entry>> = HashMap::new();
        for entry in jmdict::entries() {
            for k in entry.kanji_elements() {
                map.entry(k.text).or_default().push(entry);
            }
            for r in entry.reading_elements() {
                map.entry(r.text).or_default().push(entry);
            }
        }
        map
    })
}

/// Force the index to build now (e.g. at daemon startup) so the first lookup
/// isn't slow. Returns the number of indexed surface forms.
pub fn warm() -> usize {
    index().len()
}

/// Look up `term` (a dictionary form or a surface form) → matching entries,
/// empty when nothing matches. English glosses only.
pub fn lookup(term: &str) -> Vec<DictEntry> {
    let Some(entries) = index().get(term) else {
        return Vec::new();
    };
    // Rank by commonness so an everyday word outranks rare/archaic homonyms —
    // e.g. ない resolves to 無い ("not; nonexistent") before a rare homonym, and
    // a hovered fragment lands on its common sense first.
    let mut ranked: Vec<jmdict::Entry> = entries.clone();
    ranked.sort_by_key(|e| commonness_key(e, term));
    ranked
        .iter()
        .map(|entry| DictEntry {
            kanji: entry.kanji_elements().map(|k| k.text.to_string()).collect(),
            readings: entry
                .reading_elements()
                .map(|r| r.text.to_string())
                .collect(),
            senses: entry
                .senses()
                .map(|sense| DictSense {
                    pos: sense
                        .parts_of_speech()
                        .map(|p| format!("{p:?}"))
                        .collect(),
                    glosses: sense
                        .glosses()
                        .filter(|g| {
                            g.language == jmdict::GlossLanguage::English
                        })
                        .map(|g| g.text.to_string())
                        .collect(),
                })
                .filter(|s| !s.glosses.is_empty())
                .collect(),
        })
        .collect()
}

/// Ranking key for an entry MATCHED by `term` (lower sorts first → shown
/// first). Commonness is judged by the element that actually matched: an entry
/// like 地震 (common as じしん) must NOT rank high for its rare alternate reading
/// ない. Order: (1) matched-form common before uncommon; (2) the matched form
/// being the entry's PRIMARY (first) kanji/reading before a minor alternate —
/// this separates the everyday sense (無い's headword reading ない) from rare
/// homonyms even when neither carries a JMdict priority tag; (3) lower
/// frequency bucket (nfXX; lower = more frequent; a 0/absent bucket sorts
/// last). Priorities come from jmdict-enums.
fn commonness_key(entry: &jmdict::Entry, term: &str) -> (bool, bool, u32) {
    let mut common = false;
    let mut bucket = u32::MAX;
    let matched = entry
        .kanji_elements()
        .filter(|k| k.text == term)
        .map(|k| k.priority)
        .chain(
            entry
                .reading_elements()
                .filter(|r| r.text == term)
                .map(|r| r.priority),
        );
    for p in matched {
        if p.is_common() {
            common = true;
        }
        if p.frequency_bucket != 0 {
            bucket = bucket.min(p.frequency_bucket as u32);
        }
    }
    let primary = entry.kanji_elements().next().map(|k| k.text) == Some(term)
        || entry.reading_elements().next().map(|r| r.text) == Some(term);
    (!common, !primary, bucket)
}

/// Whether `term` is a JMdict headword (any kanji or reading form). Cheap — one
/// index hit, no entry projection. Used to repair over-segmented compounds.
pub fn is_headword(term: &str) -> bool {
    index().get(term).is_some_and(|e| !e.is_empty())
}

/// Greedily merge adjacent tokens whose concatenated surface is a JMdict
/// headword, repairing analyzer over-segmentation of compounds. IPADIC splits
/// 理事長選 into 理事 + 長 + 選, but 理事長 IS a JMdict entry, so hovering any part should
/// resolve 理事長 ("board chairman") rather than the bare fragment 長. The merged
/// token's text is the exact concatenation — so the surfaces still reproduce
/// the line (the hover-offset invariant from
/// [`annotate_line`](crate::annotate::annotate_line) holds) — and its reading
/// is the concatenation of the parts' furigana.
///
/// **Japanese only**, and `lang` is why this takes an argument at all. The
/// whole job is repairing *IPADIC's* segmentation against *JMdict*, so for any
/// other language it is at best wasted lookups and at worst a silent fusion of
/// two real words. Nothing in JMdict currently collides with French or German
/// output — space gaps break most runs, and a probe of plausible
/// punctuation-joined candidates (`l'ami`, `E-Mail`, `peut-etre`) found no
/// headwords — so this closes a latent trap rather than a live bug. Two
/// Latin-script languages arriving at these routes (SV-33) is exactly when a
/// latent trap stops being theoretical.
pub fn merge_compounds(
    lang: &str,
    tokens: Vec<AnnotatedToken>,
) -> Vec<AnnotatedToken> {
    if lang != "ja" {
        return tokens;
    }
    // longest compound (in tokens) we'll try to rebuild
    const MAX_MERGE: usize = 4;
    let mut out: Vec<AnnotatedToken> = Vec::with_capacity(tokens.len());
    let mut i = 0;
    while i < tokens.len() {
        // Longest run starting at i (>= 2 tokens) whose concatenation is a
        // headword.
        let mut end = i + 1; // exclusive; default = no merge (token i alone)
        let mut surface = tokens[i].text.clone();
        for n in 1..MAX_MERGE {
            let Some(tok) = tokens.get(i + n) else { break };
            if tok.text.trim().is_empty() {
                break; // never merge across a phrase-boundary gap
            }
            surface.push_str(&tok.text);
            if is_headword(&surface) {
                end = i + n + 1;
            }
        }
        if end > i + 1 {
            let text: String =
                tokens[i..end].iter().map(|t| t.text.as_str()).collect();
            let reading = if contains_kanji(&text) {
                Some(
                    tokens[i..end]
                        .iter()
                        .map(|t| {
                            t.reading.clone().unwrap_or_else(|| t.text.clone())
                        })
                        .collect::<String>(),
                )
            } else {
                None
            };
            out.push(AnnotatedToken {
                text: text.clone(),
                reading,
                lemma: Some(text),
            });
            i = end;
        } else {
            out.push(tokens[i].clone());
            i += 1;
        }
    }
    out
}

/// Curated grammar notes for Japanese function words — the "categories like
/// ない": particles (助詞), auxiliary/inflectional suffixes (助動詞), and the copula.
/// Hovered on their own these otherwise resolve to noisy noun homonyms (は → 葉
/// "leaf", ない → 地震's rare reading "earthquake"), when the learner needs the
/// GRAMMATICAL role. `(surface, label, one-line function)`. Surfaces with
/// several roles fold them into one note. Lindera already lemmatizes the verb
/// side (できない → でき carries lemma できる), so these notes complete the picture: the
/// verb token shows its dictionary form, the suffix token shows "negative",
/// etc.
const GRAMMAR: &[(&str, &str, &str)] = &[
    // ── Particles (助詞) ──
    (
        "は",
        "Particle",
        "topic marker — \"as for ~\" (pronounced wa)",
    ),
    ("が", "Particle", "subject marker; or \"but ~\""),
    ("を", "Particle", "direct-object marker (pronounced o)"),
    (
        "に",
        "Particle",
        "to / at / in / on — destination, time, indirect object",
    ),
    ("へ", "Particle", "to / toward — direction (pronounced e)"),
    (
        "で",
        "Particle",
        "at / in / by / with — place of action or means; also \
         て-form after voiced sounds",
    ),
    (
        "と",
        "Particle",
        "and / with; quotation \"that ~\"; or \"when / whenever \
         ~\"",
    ),
    ("や", "Particle", "and — a non-exhaustive list"),
    (
        "の",
        "Particle",
        "possessive \"~'s\"; nominalizer; or explanatory ending",
    ),
    ("も", "Particle", "also / too / even"),
    ("か", "Particle", "question marker; or \"or\""),
    ("から", "Particle", "from; or because / since"),
    ("まで", "Particle", "until / as far as"),
    ("より", "Particle", "than; from"),
    ("し", "Particle", "and — listing reasons or facts"),
    ("ば", "Particle", "conditional — \"if ~\""),
    ("のに", "Particle", "even though / despite"),
    ("ので", "Particle", "because / since"),
    ("けど", "Particle", "but / although"),
    ("けれど", "Particle", "but / although"),
    ("でも", "Particle", "but / however; or \"even ~\""),
    ("だけ", "Particle", "only / just"),
    ("しか", "Particle", "only — used with a negative"),
    ("ばかり", "Particle", "only / nothing but; or just (did)"),
    ("など", "Particle", "etc. / and so on"),
    (
        "くらい",
        "Particle",
        "about / approximately; to the extent of",
    ),
    (
        "ぐらい",
        "Particle",
        "about / approximately; to the extent of",
    ),
    ("ほど", "Particle", "to the extent of / about"),
    (
        "って",
        "Particle",
        "casual quotation / topic — \"~ is\" / \"they say ~\"",
    ),
    ("ながら", "Particle", "while ~ing — simultaneous action"),
    (
        "たり",
        "Particle",
        "listing representative actions — \"~ and the like\"",
    ),
    (
        "ね",
        "Particle",
        "sentence-final — seeking agreement, \"right?\"",
    ),
    ("よ", "Particle", "sentence-final — emphasis / informing"),
    (
        "な",
        "Particle",
        "sentence-final emotion; prohibition \"don't ~\" on a \
         plain verb; or な-adjective ending",
    ),
    ("わ", "Particle", "sentence-final — soft assertion"),
    (
        "ぞ",
        "Particle",
        "sentence-final — strong emphasis (masculine)",
    ),
    (
        "ぜ",
        "Particle",
        "sentence-final — emphasis (masculine, casual)",
    ),
    (
        "さ",
        "Particle",
        "sentence-final — casual assertion / filler",
    ),
    // ── Auxiliary / inflectional suffixes (助動詞) + copula ──
    (
        "ない",
        "Auxiliary",
        "negative — \"not ~\" (also the adjective 無い, \"there \
         isn't\")",
    ),
    ("ぬ", "Auxiliary", "negative — \"not ~\" (literary / older)"),
    (
        "ん",
        "Auxiliary",
        "negative — \"not ~\" (casual = ない); or nominalizer (= \
         の)",
    ),
    (
        "た",
        "Auxiliary",
        "past tense — \"~ed\" (or completed / state)",
    ),
    (
        "だ",
        "Copula",
        "\"is / am / are\" (plain); or past = た after voiced sounds",
    ),
    ("です", "Copula", "\"is / am / are\" (polite)"),
    ("でした", "Copula", "\"was / were\" (polite past)"),
    ("である", "Copula", "\"is\" (formal / written)"),
    ("ます", "Auxiliary", "polite verb ending"),
    ("ません", "Auxiliary", "polite negative — \"do not ~\""),
    ("ました", "Auxiliary", "polite past — \"~ed\""),
    ("ましょう", "Auxiliary", "\"let's ~\" (polite volitional)"),
    (
        "れる",
        "Auxiliary",
        "passive \"is ~ed\" or potential \"can ~\"",
    ),
    (
        "られる",
        "Auxiliary",
        "passive / potential / honorific — \"is ~ed\" / \"can \
         ~\"",
    ),
    ("せる", "Auxiliary", "causative — \"make / let ~ do\""),
    ("させる", "Auxiliary", "causative — \"make / let ~ do\""),
    ("たい", "Auxiliary", "desiderative — \"want to ~\""),
    ("たがる", "Auxiliary", "\"wants to ~\" (third person)"),
    (
        "そう",
        "Auxiliary",
        "looks like / seems (~そうだ); or hearsay \"I heard ~\"",
    ),
    (
        "よう",
        "Auxiliary",
        "seems / appears (~ようだ); or volitional \"let's ~\"",
    ),
    ("らしい", "Auxiliary", "seems / apparently / \"I hear ~\""),
    ("みたい", "Auxiliary", "like / seems like / resembles"),
    ("べき", "Auxiliary", "should / ought to"),
    (
        "まい",
        "Auxiliary",
        "negative volitional — \"won't ~ / probably not\"",
    ),
    ("う", "Auxiliary", "volitional — \"let's ~ / I'll ~\""),
    (
        "て",
        "Auxiliary",
        "て-form — connective \"~ and (then)\" / \"-ing\"",
    ),
    (
        "なきゃ",
        "Auxiliary",
        "\"must / have to ~\" (casual, < なければ)",
    ),
    (
        "なくちゃ",
        "Auxiliary",
        "\"must / have to ~\" (casual, < なくては)",
    ),
    (
        "ちゃう",
        "Auxiliary",
        "do completely / unfortunately ~ (casual, < てしまう)",
    ),
    (
        "てる",
        "Auxiliary",
        "~ing / resulting state (casual, < ている)",
    ),
    ("とく", "Auxiliary", "do ~ in advance (casual, < ておく)"),
];

/// A synthesized LEADING dictionary entry for a function word (particle /
/// auxiliary / copula), or `None` when `term` isn't one. Prepended to the
/// lookup so the grammatical role shows before any homonym — the fix for
/// hovering the "categories like ない". Modelled as a normal entry so the popup
/// renders it with no client change.
pub fn grammar_entry(term: &str) -> Option<DictEntry> {
    let (_, label, explanation) =
        GRAMMAR.iter().find(|(form, _, _)| *form == term)?;
    Some(DictEntry {
        kanji: Vec::new(),
        readings: vec![term.to_string()],
        senses: vec![DictSense {
            pos: vec![(*label).to_string()],
            glosses: vec![(*explanation).to_string()],
        }],
    })
}

/// One example word containing a kanji (for the kanji breakdown).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanjiExample {
    pub word: String,
    pub reading: String,
    /// First English gloss — a quick meaning for the example word; empty if
    /// none.
    pub gloss: String,
}

/// A form's commonness for example ranking: `(not_common, frequency_bucket)` —
/// sorts JMdict "common" words first, then by frequency. Missing → least
/// common.
fn form_commonness(form: &str) -> (bool, u32) {
    let Some(entry) = index().get(form).and_then(|e| e.first()) else {
        return (true, u32::MAX);
    };
    let mut common = false;
    let mut bucket = u32::MAX;
    for p in entry
        .kanji_elements()
        .filter(|k| k.text == form)
        .map(|k| k.priority)
    {
        if p.is_common() {
            common = true;
        }
        if p.frequency_bucket != 0 {
            bucket = bucket.min(p.frequency_bucket as u32);
        }
    }
    (!common, bucket)
}

/// Up to `limit` common compound words containing `kanji`. Built from the
/// JMdict surface-form index (same offline dataset as [`lookup`]). Prefers
/// kanji-dense 2-3 char compounds and skips slang / honorific-prefixed forms
/// (お…, サ店, …) so the examples read as real vocabulary, not noise.
pub fn words_with_kanji(kanji: char, limit: usize) -> Vec<KanjiExample> {
    fn is_katakana(c: char) -> bool {
        ('\u{30A0}'..='\u{30FF}').contains(&c)
    }
    fn is_cjk(c: char) -> bool {
        ('\u{4E00}'..='\u{9FFF}').contains(&c)
    }

    let mut forms: Vec<&'static str> = index()
        .keys()
        .filter(|form| {
            let n = form.chars().count();
            (2..=4).contains(&n)
                && form.contains(kanji)
                && !form.starts_with('お')
                && !form.starts_with('ご')
                && !form.chars().any(is_katakana)
        })
        .copied()
        .collect();
    // Common words first (JMdict priority), then kanji-dense (fewer kana), then
    // shorter — so the examples are the vocabulary a learner actually meets,
    // not obscure compounds. sort_by_cached_key computes each form's key just
    // once.
    let kana = |s: &str| s.chars().filter(|c| !is_cjk(*c)).count();
    forms.sort_by_cached_key(|form| {
        let (not_common, bucket) = form_commonness(form);
        (not_common, bucket, kana(form), form.chars().count(), *form)
    });
    forms
        .into_iter()
        .take(limit)
        .map(|form| {
            let entry = index().get(form).and_then(|entries| entries.first());
            let reading = entry
                .and_then(|e| e.reading_elements().next())
                .map(|r| r.text.to_string())
                .unwrap_or_default();
            let gloss = entry
                .and_then(|e| e.senses().next())
                .and_then(|s| {
                    s.glosses()
                        .find(|g| g.language == jmdict::GlossLanguage::English)
                })
                .map(|g| g.text.to_string())
                .unwrap_or_default();
            KanjiExample {
                word: form.to_string(),
                reading,
                gloss,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all_glosses(entries: &[DictEntry]) -> Vec<String> {
        entries
            .iter()
            .flat_map(|e| e.senses.iter())
            .flat_map(|s| s.glosses.iter())
            .cloned()
            .collect()
    }

    #[test]
    fn looks_up_a_common_kanji_word() {
        let entries = lookup("猫");
        assert!(!entries.is_empty(), "猫 should be in JMdict");
        let glosses = all_glosses(&entries);
        assert!(
            glosses.iter().any(|g| g.to_lowercase().contains("cat")),
            "expected 'cat' among glosses, got {glosses:?}"
        );
        // The reading is carried for display.
        assert!(entries
            .iter()
            .any(|e| e.readings.iter().any(|r| r == "ねこ")));
    }

    #[test]
    fn looks_up_by_kana_reading_too() {
        assert!(
            !lookup("ねこ").is_empty(),
            "the reading ねこ should resolve"
        );
    }

    #[test]
    fn unknown_term_is_empty() {
        assert!(lookup("ぜったいにじしょにのっていないことば").is_empty());
    }

    #[test]
    fn warm_indexes_many_forms() {
        assert!(
            warm() > 10_000,
            "the embedded dataset should index many forms"
        );
    }

    #[test]
    fn ranks_the_common_meaning_ahead_of_rare_homonyms() {
        // The reported bug: hovering ない surfaced rare homonyms (earthquake /
        // deceased) ahead of the everyday 無い ("not; nonexistent"). Ranking by
        // commonness must put the common meaning first.
        let entries = lookup("ない");
        assert!(!entries.is_empty(), "ない should resolve");
        // 地震 ("earthquake") carries ない only as a rare alternate reading; the
        // everyday meaning (無い / the kana ない, "not; nonexistent") must rank
        // first.
        let first = all_glosses(&entries)
            .first()
            .cloned()
            .unwrap_or_default()
            .to_lowercase();
        assert!(
            !first.contains("earthquake") && !first.contains("inside"),
            "common meaning must outrank rare homonyms; first gloss = {first:?}"
        );
    }

    #[test]
    fn merges_an_over_split_compound_and_keeps_the_line_intact() {
        // IPADIC splits 理事長 into 理事 + 長; 理事長 is a JMdict headword, so merge.
        let tokens = vec![
            AnnotatedToken {
                text: "理事".into(),
                reading: Some("りじ".into()),
                lemma: Some("理事".into()),
            },
            AnnotatedToken {
                text: "長".into(),
                reading: Some("ちょう".into()),
                lemma: Some("長".into()),
            },
            AnnotatedToken {
                text: "選".into(),
                reading: Some("せん".into()),
                lemma: Some("選".into()),
            },
        ];
        let merged = merge_compounds("ja", tokens);
        assert_eq!(merged.len(), 2, "理事+長 merge; 選 stays: {merged:?}");
        assert_eq!(merged[0].text, "理事長");
        assert_eq!(merged[0].reading.as_deref(), Some("りじちょう"));
        assert_eq!(merged[0].lemma.as_deref(), Some("理事長"));
        // Surfaces still concatenate back to the original line.
        let joined: String = merged.iter().map(|t| t.text.clone()).collect();
        assert_eq!(joined, "理事長選");
    }

    #[test]
    fn merge_leaves_non_compounds_untouched() {
        let tokens = vec![
            AnnotatedToken {
                text: "猫".into(),
                reading: Some("ねこ".into()),
                lemma: Some("猫".into()),
            },
            AnnotatedToken {
                text: "が".into(),
                reading: None,
                lemma: None,
            },
        ];
        let merged = merge_compounds("ja", tokens.clone());
        assert_eq!(merged, tokens, "猫 + が is not a headword; no merge");
    }

    #[test]
    fn non_japanese_languages_are_returned_untouched() {
        // The merger exists to repair IPADIC's segmentation against JMdict.
        // Running it over French or German is at best wasted index lookups and
        // at worst a silent fusion of two real words into one "compound" the
        // learner never met — and since SV-33 those languages actually reach
        // /v2/tokenize, /v2/segment and the annotated-episode route.
        //
        // Built from a punctuation-joined run on purpose: whitespace gaps
        // already stop a merge, so anything that COULD fuse has to be joined by
        // something else (`l'ami`, `E-Mail`).
        let tokens = vec![
            AnnotatedToken {
                text: "l".into(),
                reading: None,
                lemma: None,
            },
            AnnotatedToken {
                text: "'".into(),
                reading: None,
                lemma: None,
            },
            AnnotatedToken {
                text: "ami".into(),
                reading: None,
                lemma: Some("ami".into()),
            },
        ];
        for lang in ["fr", "de", "es", "en", ""] {
            assert_eq!(
                merge_compounds(lang, tokens.clone()),
                tokens,
                "{lang} must pass through"
            );
        }
    }

    #[test]
    fn grammar_note_leads_for_function_words() {
        let wa = grammar_entry("は").expect("は is a particle");
        assert_eq!(wa.readings, vec!["は".to_string()]);
        assert_eq!(wa.senses[0].pos, vec!["Particle".to_string()]);
        assert!(
            wa.senses[0].glosses[0].contains("topic"),
            "got {:?}",
            wa.senses[0].glosses
        );

        let nai = grammar_entry("ない").expect("ない is an auxiliary");
        assert!(nai.senses[0].glosses[0].to_lowercase().contains("negative"));
    }

    #[test]
    fn grammar_note_is_none_for_content_words() {
        assert!(grammar_entry("猫").is_none());
        assert!(grammar_entry("理事長").is_none());
    }
}

pub fn frequency_evidence(term: &str) -> serde_json::Value {
    let best = index().get(term).and_then(|entries| {
        entries.iter().min_by_key(|e| commonness_key(e, term))
    });
    let Some(entry) = best else {
        return serde_json::json!({"source":"JMdict","available":false});
    };
    let (not_common, _, bucket) = commonness_key(entry, term);
    serde_json::json!({
        "source": "JMdict priority tags",
        "sourceUrl": "https://www.edrdg.org/wiki/\
                      JMdict-EDICT_Dictionary_Project.html",
        "common": !not_common,
        "newspaperRankBand": if bucket == u32::MAX {
            None
        } else {
            Some([(bucket - 1) * 500 + 1, bucket * 500])
        },
        "limitation": "Rough matched-spelling commonness; newspaper band \
                       is not \
                       spoken or sense-specific frequency.",
    })
}

/// Reference metadata, with its evidence limits preserved in the API names.
pub fn reading_metadata(term: &str) -> serde_json::Value {
    static LEVELS: OnceLock<HashMap<String, u8>> = OnceLock::new();
    let levels = LEVELS.get_or_init(|| {
        serde_json::from_str(include_str!("data/kanji-levels.json"))
            .unwrap_or_default()
    });
    let priorities = index()
        .get(term)
        .into_iter()
        .flatten()
        .map(|e| commonness_key(e, term))
        .collect::<Vec<_>>();
    let bucket = priorities
        .iter()
        .map(|p| p.2)
        .filter(|v| *v != u32::MAX)
        .min();
    let kanji: Vec<_> = term
        .chars()
        .filter_map(|c| {
            levels.get(&c.to_string()).map(|level| {
                serde_json::json!({ "kanji": c.to_string(), "level": level })
            })
        })
        .collect();
    serde_json::json!({
        "common": priorities.iter().any(|p| !p.0),
        "frequencyBand": bucket.map(|b| serde_json::json!({
            "min": (b - 1) * 500 + 1,
            "max": b * 500,
            "source": "JMdict newspaper frequency",
        })),
        "kanjiLevels": kanji,
        "levelSource": "Unofficial JLPT kanji levels · kanji-data / Jonathan \
                        Waller",
    })
}

#[cfg(test)]
mod reading_metadata_tests {
    #[test]
    fn levels_and_frequency_are_labeled_as_reference_evidence() {
        let meta = super::reading_metadata("日本");
        assert_eq!(meta["kanjiLevels"].as_array().unwrap().len(), 2);
        assert!(meta["levelSource"].as_str().unwrap().contains("Unofficial"));
        if let Some(band) = meta["frequencyBand"].as_object() {
            assert_eq!(
                band["max"].as_u64().unwrap() - band["min"].as_u64().unwrap(),
                499
            );
        }
        assert!(super::reading_metadata("not-a-japanese-word")
            ["frequencyBand"]
            .is_null());
    }
}
