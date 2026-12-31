use super::{WatchAction, WatchItem};
use serde::{Deserialize, Serialize};

/// The scheduler uses the server receipt time. The timeline preserves the
/// original attempt time, even when the grade sat in an offline queue.
#[derive(Deserialize)]
pub struct HistoryPrompt {
    at: i64,
    direction: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineCheck {
    pub id: String,
    pub item_id: String,
    pub direction: String,
    pub rating: i16,
    pub at: i64,
}

impl HistoryPrompt {
    pub(crate) fn accepted(
        self,
        item: &WatchItem,
        action: &WatchAction,
    ) -> Option<LineCheck> {
        let term = item.focus.trim();
        if term.is_empty()
            || term.len() > 512
            || term.contains('\0')
            || item.lang.is_empty()
            || item.lang.len() > 64
            || item.lang.contains('\0')
            || self.at <= 0
        {
            return None;
        }
        match (item.learning_kind.as_str(), self.direction.as_str()) {
            ("listening", "listening") => {}
            ("listening", _) => return None,
            (_, "reading" | "production") => {}
            _ => return None,
        }
        let rating = match action
            .action
            .strip_prefix("episode_")
            .unwrap_or(&action.action)
        {
            "again" => 1,
            "hard" => 2,
            "good" => 3,
            "easy" => 4,
            _ => return None,
        };
        Some(LineCheck {
            id: action.id.to_string(),
            item_id: item.id.clone(),
            rating,
            direction: self.direction,
            at: self.at.min(action.at_ms),
        })
    }
}
