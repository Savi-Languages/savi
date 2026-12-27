//! Reproducible public dictionary export for the browser/native offline reader.
//! No account, story, history, recording or provider data is included.
use savi_study::dict;
use std::collections::{BTreeMap, BTreeSet, HashMap};

fn main() {
    let forms: BTreeSet<&str> = jmdict::entries()
        .flat_map(|entry| {
            entry
                .kanji_elements()
                .map(|k| k.text)
                .chain(entry.reading_elements().map(|r| r.text))
                .collect::<Vec<_>>()
        })
        .collect();
    let mut unique = HashMap::<String, usize>::new();
    let mut entries = Vec::new();
    let mut index = BTreeMap::new();
    for form in forms {
        let mut ranked = dict::lookup(form);
        if let Some(grammar) = dict::grammar_entry(form) {
            ranked.insert(0, grammar);
        }
        let ids: Vec<usize> = ranked
            .into_iter()
            .map(|entry| {
                let key = serde_json::to_string(&entry).unwrap();
                *unique.entry(key).or_insert_with(|| {
                    entries.push(entry);
                    entries.len() - 1
                })
            })
            .collect();
        index.insert(form, ids);
    }
    serde_json::to_writer(
        std::io::stdout().lock(),
        &serde_json::json!({
            "version": 1, "lang": "ja", "entries": entries, "forms": index,
            "source": "JMdict / EDRDG; English glosses, common and uncommon \
                 vocabulary from Savi's pinned jmdict crate",
            "license": "https://creativecommons.org/licenses/by-sa/4.0/",
            "attribution": "Copyright James William BREEN and The Electronic \
                 Dictionary Research and Development Group",
        }),
    )
    .unwrap();
}
