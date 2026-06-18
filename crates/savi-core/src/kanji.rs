//! Per-kanji breakdown — Heisig *Remembering the Kanji* keyword, primitive
//! components, and a mnemonic story — embedded in the binary so a hover popup
//! or a mined card can show "what this character means and how to remember it"
//! fully offline.
//!
//! The dataset (`data/rtk-kanji.json`, ~3000 frames) is prebuilt: stories are
//! sourced from the user's own Anki RTK deck where present and an algorithmic
//! fallback otherwise — i.e. the three-tier "your story → generated" resolved
//! ahead of time. It's a pure addition: a word with no kanji (or a kanji not
//! in the set) simply contributes nothing to the breakdown.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

/// One kanji's breakdown.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanjiInfo {
    /// The character itself (a string so it serializes cleanly to JSON).
    pub kanji: String,
    /// Heisig keyword — the character's core meaning.
    pub keyword: String,
    /// Primitive components it decomposes into (may be empty).
    pub components: Vec<String>,
    /// Mnemonic story (always present in the bundled set, but optional so the
    /// type tolerates a sparser source later).
    pub story: Option<String>,
}

/// Bundled record shape (compact keys to keep the embedded JSON small).
#[derive(serde::Deserialize)]
struct RawEntry {
    k: String,
    kw: String,
    #[serde(default)]
    c: Vec<String>,
    #[serde(default)]
    story: Option<String>,
}

#[derive(serde::Deserialize)]
struct RawFile {
    entries: Vec<RawEntry>,
}

static INDEX: OnceLock<HashMap<char, KanjiInfo>> = OnceLock::new();

const RAW: &str = include_str!("data/rtk-kanji.json");

fn index() -> &'static HashMap<char, KanjiInfo> {
    INDEX.get_or_init(|| {
        let file: RawFile =
            serde_json::from_str(RAW).unwrap_or_else(|_| RawFile { entries: Vec::new() });
        let mut map = HashMap::with_capacity(file.entries.len());
        for e in file.entries {
            let Some(ch) = e.k.chars().next() else {
                continue;
            };
            map.insert(
                ch,
                KanjiInfo { kanji: e.k, keyword: e.kw, components: e.c, story: e.story },
            );
        }
        map
    })
}

/// Force the index to build now (e.g. at daemon startup). Returns the number
/// of kanji indexed.
pub fn warm() -> usize {
    index().len()
}

/// Look up one kanji character's breakdown, or `None` when it's not in the set.
pub fn lookup(ch: char) -> Option<&'static KanjiInfo> {
    index().get(&ch)
}

/// The breakdown for every kanji in `term`, in first-appearance order,
/// de-duplicated (so 人々 lists 人 once). Kana, punctuation, and unknown
/// kanji are skipped.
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

/// CJK ideograph test — the common block, Extension A, and compatibility
/// ideographs (matches [`crate::annotate::contains_kanji`]'s ranges).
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
    fn index_loads_the_full_set() {
        assert!(warm() > 2000, "the embedded RTK set should index ~3000 kanji");
    }

    #[test]
    fn looks_up_a_common_kanji() {
        let info = lookup('一').expect("一 is in the RTK set");
        assert_eq!(info.kanji, "一");
        assert_eq!(info.keyword.to_lowercase(), "one");
        assert!(info.story.is_some());
    }

    #[test]
    fn breakdown_covers_each_kanji_once_in_order_and_skips_kana() {
        // 黙秘 — two kanji; を is kana and must be skipped.
        let b = breakdown("黙秘を");
        assert_eq!(b.len(), 2);
        assert_eq!(b[0].kanji, "黙");
        assert_eq!(b[1].kanji, "秘");
    }

    #[test]
    fn breakdown_dedupes_repeated_kanji() {
        let b = breakdown("人人"); // 人 twice
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].kanji, "人");
    }

    #[test]
    fn kana_only_term_has_no_breakdown() {
        assert!(breakdown("しかし").is_empty());
    }
}
