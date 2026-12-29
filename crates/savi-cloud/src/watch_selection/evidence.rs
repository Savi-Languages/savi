use super::{
    Digest, Evidence, HashSet, KnowledgeEntry, KnowledgeSnapshot, Pick,
    Reverse, Sha256, WatchItem,
};

fn normalized(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

fn word_spaced(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn phrase_occurs(line: &str, focus: &str, lang: &str) -> bool {
    if focus.trim().is_empty() {
        return false;
    }
    if matches!(lang, "ja" | "zh") {
        let focus = normalized(focus);
        return focus.chars().count() >= 2 && normalized(line).contains(&focus);
    }
    let line = word_spaced(line);
    let focus = word_spaced(focus);
    !focus.is_empty() && format!(" {line} ").contains(&format!(" {focus} "))
}

pub(crate) fn evidence_version(
    folded_through_seq: i64,
    folded_rows: i64,
    snapshot: Option<&KnowledgeSnapshot>,
    baseline: &str,
    lang: &str,
    saved: &[WatchItem],
) -> String {
    fn text(hasher: &mut Sha256, value: &str) {
        hasher.update((value.len() as u64).to_le_bytes());
        hasher.update(value.as_bytes());
    }
    let mut hasher = Sha256::new();
    let mut anki_entries: Vec<_> = snapshot
        .map(|value| value.entries.iter().collect())
        .unwrap_or_default();
    anki_entries.sort_by(|a, b| {
        a.text
            .cmp(&b.text)
            .then_with(|| a.method.cmp(&b.method))
            .then_with(|| a.interval_days.cmp(&b.interval_days))
    });
    for entry in anki_entries {
        text(&mut hasher, &entry.text);
        text(&mut hasher, &entry.method);
        hasher.update(entry.interval_days.to_le_bytes());
        hasher.update([entry.suspended as u8, entry.reviewed as u8]);
    }
    let mut review_evidence: Vec<_> =
        saved.iter().filter(|item| item.lang == lang).collect();
    review_evidence.sort_by_key(|item| item.id.as_str());
    for item in review_evidence {
        text(&mut hasher, &item.id);
        text(&mut hasher, &item.focus);
        text(&mut hasher, &item.meaning);
        text(&mut hasher, &item.state);
        text(&mut hasher, item.feedback.as_deref().unwrap_or(""));
        text(&mut hasher, &item.learning_kind);
        hasher.update(item.due_at_ms.to_le_bytes());
        hasher.update([item.dismissed as u8]);
        if let Some(schedule) = item.schedule {
            hasher.update([1]);
            hasher.update(schedule.stability.to_bits().to_le_bytes());
            hasher.update(schedule.difficulty.to_bits().to_le_bytes());
            hasher.update(schedule.anchor_ms.to_le_bytes());
            hasher.update(schedule.reviews.to_le_bytes());
        } else {
            hasher.update([0]);
        }
    }
    let digest = hasher.finalize();
    format!(
        "{folded_through_seq}:{folded_rows}:baseline-v4:{baseline}\
         :learner:{digest:x}"
    )
}

pub(super) fn related_anki_entries<'a>(
    line: &str,
    evidence: &[Evidence],
    entries: &'a [KnowledgeEntry],
) -> Vec<&'a KnowledgeEntry> {
    let line = normalized(line);
    let target_forms: HashSet<String> = evidence
        .iter()
        .flat_map(|word| [normalized(&word.lemma), normalized(&word.surface)])
        .filter(|form| !form.is_empty())
        .collect();
    let meaningful_lemmas: Vec<String> = evidence
        .iter()
        .map(|word| normalized(&word.lemma))
        .filter(|lemma| lemma.chars().count() >= 2)
        .collect();
    let mut candidates: Vec<_> = entries
        .iter()
        .filter_map(|entry| {
            let text = normalized(&entry.text);
            let length = text.chars().count();
            if text.is_empty() {
                return None;
            }
            let tier = if target_forms.contains(&text) {
                0
            } else if length >= 3 && line.contains(&text) {
                1
            } else if meaningful_lemmas.iter().any(|lemma| text.contains(lemma))
            {
                2
            } else {
                return None;
            };
            // Relevance comes first. Within a tier, active reviewed evidence is
            // more useful than an unseen or suspended card. For an exact phrase
            // from the line, prefer the phrase carrying more context instead of
            // letting a tiny substring crowd it out.
            let length_rank = if tier == 1 {
                usize::MAX - length
            } else {
                length
            };
            Some((
                (
                    tier,
                    length_rank,
                    entry.suspended,
                    !entry.reviewed,
                    Reverse(entry.interval_days),
                ),
                text,
                entry,
            ))
        })
        .collect();
    candidates.sort_by_key(|(rank, _, _)| *rank);

    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .filter(|(_, text, _)| seen.insert(text.clone()))
        .take(25)
        .map(|(_, _, entry)| entry)
        .collect()
}

/// Defensive acceptance rules; malformed/uncertain answers stay pending.
pub fn validate_decision(
    p: Pick,
    line: &str,
    evidence: &[Evidence],
) -> Result<Pick, String> {
    // Confidence is a model-authored heuristic, not calibrated learner
    // knowledge. Keep a low sanity floor, then rely on the source quote,
    // supplied lemmas, category, novelty and familiarity checks below.
    if !p.confidence.is_finite() || p.confidence < 0.70 || p.confidence > 1.0 {
        return Err("AI is not confident enough yet".into());
    }
    if p.reason.trim().len() < 10
        || p.reason.len() > 1200
        || p.focus.len() > 512
        || p.meaning.len() > 4000
        || p.novelty.len() > 2000
        || p.quote.len() > 16000
        || p.target_lemmas.len() > 8
    {
        return Err("AI returned an incomplete explanation".into());
    }
    if !matches!(p.decision.as_str(), "save" | "skip") {
        return Err("AI needs more context".into());
    }
    if p.decision == "skip" {
        if p.category == "noise" {
            return Ok(p);
        }
        if p.category != "already_known"
            || evidence.is_empty()
            || evidence.iter().any(|e| e.status != "known")
        {
            return Err(
                "There is not enough evidence to declare this whole line known"
                    .into(),
            );
        }
        return Ok(p);
    }
    if !matches!(
        p.category.as_str(),
        "new_word" | "new_expression" | "refresh" | "unique_sentence"
    ) || p.focus.trim().is_empty()
        || p.meaning.trim().is_empty()
        || p.quote.trim().is_empty()
        || !normalized(line).contains(&normalized(&p.quote))
    {
        return Err("AI selected an unsupported phrase or meaning".into());
    }
    if p.target_lemmas
        .iter()
        .any(|l| !evidence.iter().any(|e| &e.lemma == l))
    {
        return Err("AI invented a vocabulary match".into());
    }
    if p.category == "new_word"
        && (p.target_lemmas.is_empty()
            || !p.target_lemmas.iter().any(|l| {
                evidence
                    .iter()
                    .any(|e| &e.lemma == l && e.status != "known")
            }))
    {
        return Err("The suggested new word is already familiar".into());
    }
    if p.category != "new_word" && p.novelty.trim().chars().count() < 20 {
        return Err(
            "AI did not identify a specific new use or review need".into()
        );
    }
    Ok(p)
}
