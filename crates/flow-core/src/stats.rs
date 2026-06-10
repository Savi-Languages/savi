/// Daily summary surfaced on the Today dashboard.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayStats {
    pub events_captured: u64,
    pub minutes_listened: u32,
    pub top_app: Option<String>,
}

/// Placeholder until the capture pipeline feeds the event store.
pub fn fake_today_stats() -> TodayStats {
    TodayStats {
        events_captured: 42,
        minutes_listened: 37,
        top_app: Some("Netflix".into()),
    }
}
