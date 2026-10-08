//! Per-kanji breakdown — KANJIDIC readings/meanings + Heisig RTK keyword,
//! components, and a mnemonic story — embedded in the binary so a hover popup
//! or a mined card can show a full kanji entry fully offline.
//!
//! Two bundled datasets, merged by character:
//! - `data/kanji-readings.json` (~12.6k) — on'yomi, kun'yomi, KANJIDIC
//!   meanings.
//! - `data/rtk-kanji.json` (~3k) — Heisig keyword, primitive components, and a
//!   mnemonic story (sourced your-Anki-then-generated).
//!
//! A kanji in only one set still resolves (RTK-only → no readings;
//! readings-only → first meaning used as the keyword). Example words containing
//! a kanji are computed at lookup time from JMdict (see
//! [`crate::dict::words_with_kanji`]), not bundled here.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

/// One kanji's breakdown.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanjiInfo {
    /// The character itself (a string so it serializes cleanly to JSON).
    pub kanji: String,
    /// Heisig keyword (core meaning); falls back to the first KANJIDIC meaning.
    pub keyword: String,
    /// On'yomi readings (katakana).
    pub on: Vec<String>,
    /// Kun'yomi readings (hiragana, with okurigana `.` markers).
    pub kun: Vec<String>,
    /// KANJIDIC English meanings.
    pub meanings: Vec<String>,
    /// RTK primitive components (may be empty).
    pub components: Vec<String>,
    /// The user's own RTK mnemonic story (present for the ~3k RTK frames).
    pub story: Option<String>,
    /// A second, community RTK mnemonic (Koohii-style). Shown alongside `story`
    /// when both exist; the only story for kanji outside the user's set.
    pub community_story: Option<String>,
}

/// RTK record (compact keys to keep the embedded JSON small).
#[derive(serde::Deserialize)]
struct RawRtk {
    k: String,
    kw: String,
    #[serde(default)]
    c: Vec<String>,
    #[serde(default)]
    story: Option<String>,
}

#[derive(serde::Deserialize)]
struct RawRtkFile {
    entries: Vec<RawRtk>,
}

/// KANJIDIC readings record (compact keys: o=on, k=kun, m=meanings).
#[derive(serde::Deserialize, Default)]
struct RawReadings {
    #[serde(default)]
    o: Vec<String>,
    #[serde(default)]
    k: Vec<String>,
    #[serde(default)]
    m: Vec<String>,
}

/// Community RTK story record (keyed by kanji in the bundle: `{kw, story}`).
#[derive(serde::Deserialize)]
struct RawCommunity {
    kw: String,
    story: String,
}

static INDEX: OnceLock<HashMap<char, KanjiInfo>> = OnceLock::new();

const RAW_RTK: &str = include_str!("data/rtk-kanji.json");
const RAW_READINGS: &str = include_str!("data/kanji-readings.json");
const RAW_COMMUNITY: &str = include_str!("data/rtk-stories-community.json");

fn index() -> &'static HashMap<char, KanjiInfo> {
    INDEX.get_or_init(|| {
        let readings: HashMap<String, RawReadings> =
            serde_json::from_str(RAW_READINGS).unwrap_or_default();
        let rtk: RawRtkFile =
            serde_json::from_str(RAW_RTK).unwrap_or_else(|_| RawRtkFile {
                entries: Vec::new(),
            });

        let mut map: HashMap<char, KanjiInfo> =
            HashMap::with_capacity(readings.len());

        // RTK frames first (they carry keyword + components + story).
        for e in rtk.entries {
            let Some(ch) = e.k.chars().next() else {
                continue;
            };
            let r = readings.get(&e.k);
            map.insert(
                ch,
                KanjiInfo {
                    kanji: e.k.clone(),
                    keyword: e.kw,
                    on: r.map(|r| r.o.clone()).unwrap_or_default(),
                    kun: r.map(|r| r.k.clone()).unwrap_or_default(),
                    meanings: r.map(|r| r.m.clone()).unwrap_or_default(),
                    components: e.c,
                    story: e.story,
                    community_story: None,
                },
            );
        }

        // Then every other kanji that has readings but no RTK frame.
        for (lit, r) in readings {
            let Some(ch) = lit.chars().next() else {
                continue;
            };
            map.entry(ch).or_insert_with(|| KanjiInfo {
                keyword: r.m.first().cloned().unwrap_or_default(),
                kanji: lit,
                on: r.o,
                kun: r.k,
                meanings: r.m,
                components: Vec::new(),
                story: None,
                community_story: None,
            });
        }

        // Overlay the community RTK stories (a second mnemonic per kanji). For
        // a kanji already indexed it fills `community_story`; a kanji only in
        // this set (no readings / RTK frame) is inserted story-first with its
        // keyword.
        let community: HashMap<String, RawCommunity> =
            serde_json::from_str(RAW_COMMUNITY).unwrap_or_default();
        for (lit, c) in community {
            let Some(ch) = lit.chars().next() else {
                continue;
            };
            if let Some(info) = map.get_mut(&ch) {
                info.community_story = Some(c.story);
            } else {
                map.insert(
                    ch,
                    KanjiInfo {
                        keyword: c.kw,
                        kanji: lit,
                        on: Vec::new(),
                        kun: Vec::new(),
                        meanings: Vec::new(),
                        components: Vec::new(),
                        story: None,
                        community_story: Some(c.story),
                    },
                );
            }
        }
        map
    })
}

/// Force the index to build now (e.g. at daemon startup). Returns the count.
pub fn warm() -> usize {
    index().len()
}

/// Look up one kanji character's breakdown, or `None` when it's not indexed.
pub fn lookup(ch: char) -> Option<&'static KanjiInfo> {
    index().get(&ch)
}

/// The breakdown for every kanji in `term`, in first-appearance order,
/// de-duplicated. Kana, punctuation, and unknown kanji are skipped.
pub fn breakdown(term: &str) -> Vec<KanjiInfo> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for ch in term.chars() {
        if !is_kanji(ch) || !seen.insert(ch) {
            continue;
        }
        if let Some(info) = lookup(ch) {
            out.push(info.clone());
        }
    }
    out
}

/// CJK ideograph test (matches [`crate::annotate::contains_kanji`]'s ranges).
fn is_kanji(c: char) -> bool {
    matches!(c,
        '\u{4E00}'..='\u{9FFF}'
        | '\u{3400}'..='\u{4DBF}'
        | '\u{F900}'..='\u{FAFF}'
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_loads_both_datasets() {
        assert!(warm() > 10_000, "readings set is ~12.6k kanji");
    }

    #[test]
    fn rtk_kanji_have_keyword_readings_and_story() {
        let info = lookup('黙').expect("黙 indexed");
        assert_eq!(info.keyword.to_lowercase(), "silence");
        assert!(
            info.on.iter().any(|r| r == "モク"),
            "on'yomi: {:?}",
            info.on
        );
        assert!(
            info.kun.iter().any(|r| r.starts_with("だま")),
            "kun'yomi: {:?}",
            info.kun
        );
        assert!(!info.meanings.is_empty());
        assert!(info.story.is_some());
        // 黙 carries a second (community) RTK story too.
        assert!(info.community_story.is_some(), "community story for 黙");
        assert_ne!(info.story, info.community_story, "the two stories differ");
    }

    #[test]
    fn readings_only_kanji_still_resolve_with_a_meaning_keyword() {
        // A common kanji whose readings exist; keyword falls back to a meaning.
        let info = lookup('万').expect("万 indexed");
        assert!(info.on.iter().any(|r| r == "マン"));
        assert!(!info.keyword.is_empty());
    }

    #[test]
    fn breakdown_skips_kana_and_dedupes() {
        let b = breakdown("黙秘を黙");
        assert_eq!(b.len(), 2);
        assert_eq!(b[0].kanji, "黙");
        assert_eq!(b[1].kanji, "秘");
    }
}
