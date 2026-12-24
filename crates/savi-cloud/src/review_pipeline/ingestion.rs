//! Immutable Reading documents are durable input. Expand at most 25 sentences
//! per transaction, without fetching a whole book or calling AI on the request
//! path.
use super::{valid_line, Job};
use crate::reading::Sentence;
use serde_json::{json, Value};
pub const BATCH: usize = 25;
pub fn jobs(
    user: &str,
    id: &str,
    title: &str,
    author: &str,
    offset: usize,
    sentences: &[Sentence],
) -> Vec<Job> {
    // Match the PostgreSQL Review projection in the memory store too.
    // Leave the synced Reading document and checkpoint previews intact.
    let project = |s: &str| s.replace('\0', " ");
    let author = project(author);
    let title = project(title);
    // Include the previous three context sentences in the bounded source slice.
    let begin = offset.saturating_sub(3);
    sentences
        .iter()
        .enumerate()
        .skip(offset - begin)
        .filter_map(|(n, s)| {
            let timed = s.start_ms.zip(s.end_ms).filter(|(start, end)| {
                *start >= 0 && end > start && end - start <= 120000
            });
            let line = serde_json::from_value(json!({"lang":"ja",
            "episodeId":format!("reading:{id}:{}",begin+n),
            "show":author,
                "episodeTitle":title,
                "lineStartMs":timed.map_or(0,|v|v.0),
                "lineEndMs":timed.map_or(0,|v|v.1),
            "textTiming":if timed.is_some(){"timed"}else{"untimed"},
                "lineText":project(&s.text),
                "kind":"hover",
            "context":sentences[n.saturating_sub(3)..n].iter().map(|s|&s.text)
            .map(|t|project(t)).filter(|t|t.len()<=4000).collect::<Vec<_>>() }))
            .ok()?;
            valid_line(&line).then(|| Job::stored(user, line))
        })
        .collect()
}
pub fn status(id: &str, offset: usize, total: usize, blocked: bool) -> Value {
    json!({"episodeId":format!("reading:{id}"),
    "status":if blocked {
        "queue_full"
    } else if offset >= total {
        "source_prepared"
    } else {
        "source_pending"
    },

    "count":total.saturating_sub(offset),
    "nextAttemptAtMs":0})
}

pub fn episode_group(id: &str) -> String {
    if id.starts_with("reading:") {
        if let Some((document, index)) = id.rsplit_once(':') {
            if index.parse::<usize>().is_ok() {
                return document.into();
            }
        }
    }
    id.into()
}
