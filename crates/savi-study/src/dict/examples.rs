use super::*;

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
