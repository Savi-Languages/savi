use super::*;

pub(super) fn cue_batch(episode: &Value, sidecar: &Value) -> Vec<Value> {
    if episode["lang"] != "ja" || sidecar["lang"] != "ja" {
        return vec![];
    }
    let Some(lines) = sidecar["lines"].as_array() else {
        return vec![];
    };
    lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| {
            let start = line["sourceStartMs"].as_i64()?;
            let duration =
                line["endMs"].as_i64()? - line["startMs"].as_i64()?;
            let text = line["text"].as_str()?;
            if start < 0
                || duration <= 0
                || duration > 120000
                || text.trim().is_empty()
                || text.len() > 4000
            {
                return None;
            }
            Some(json!({"lang":"ja","episodeId":episode["captureId"].as_str()
            .or(episode["id"].as_str())?,
            "show":episode["show"].as_str().unwrap_or(""),
                "episodeTitle":episode["title"].as_str().unwrap_or(""),
            "lineStartMs":start,"lineEndMs":start+duration,"lineText":text,
            "context":lines[i.saturating_sub(2)..i].iter()
            .filter_map(|l|l["text"].as_str()).filter(|s|s.len()<=4000)
            .collect::<Vec<_>>(),
            "kind":"hover","focus":"","meaning":"","reason":"","dwellMs":0}))
        })
        .collect()
}

pub(super) fn compatible_manifest(current: &Value, ids: &[String]) -> bool {
    current["deleted"] != true
        && current["revision"].as_i64().is_some_and(|v| v > 0)
        && current["analysisIds"].as_array().is_some_and(|old| {
            old.len() == ids.len()
                && old.iter().all(|id| {
                    id.as_str()
                        .is_some_and(|id| ids.iter().any(|new| new == id))
                })
        })
}
