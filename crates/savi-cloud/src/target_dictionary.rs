//! Offline Japanese target glosses; same JMdict lookup and sense ordering as
//! the daemon.
use std::collections::HashMap;
use std::sync::OnceLock;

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

/// Verified matched-spelling evidence, not a spoken-frequency estimate.
pub fn frequency_evidence(term: &str) -> serde_json::Value {
    let best = index().get(term).and_then(|entries| {
        entries.iter().min_by_key(|e| commonness_key(e, term))
    });
    let Some(entry) = best else {
        return serde_json::json!({"source":"JMdict","available":false});
    };
    let (not_common, _, bucket) = commonness_key(entry, term);
    const SOURCE_URL: &str = concat!(
        "https://www.edrdg.org/wiki/",
        "JMdict-EDICT_Dictionary_Project.html"
    );
    const LIMITATION: &str = concat!(
        "Rough matched-spelling commonness; newspaper band is not spoken ",
        "or sense-specific frequency."
    );
    let band = if bucket == u32::MAX {
        None
    } else {
        Some([(bucket - 1) * 500 + 1, bucket * 500])
    };
    serde_json::json!({
        "source": "JMdict priority tags",
        "sourceUrl": SOURCE_URL,
        "common": !not_common,
        "newspaperRankBand": band,
        "limitation": LIMITATION,
    })
}
