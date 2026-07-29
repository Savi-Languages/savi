//! OpenSubtitles subtitle fetch (SV-30 show selector).
//!
//! The credential is PER-USER (their own consumer key from the `api_keys`
//! table), so unlike the TMDB/AI holders this is not an env-configured
//! `Option` on `AppState` — "no key" is a per-user 412, not a deployment 501.
//! The provider itself is always present; only the transport is swappable
//! (`UreqOpenSubtitles` / `FakeOpenSubtitles`, mirroring `posters.rs`).
//!
//! Flow per episode: `GET /subtitles?parent_tmdb_id&season_number&
//! episode_number&languages` → best file (highest download count) →
//! `POST /download` (this is what the daily quota meters) → fetch the link.
//! Quota semantics live in the caller (`shows.rs`): a [`FetchError::Quota`]
//! marks the key exhausted until UTC midnight and rotates to the next one.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

const OPENSUBS_BASE: &str = "https://api.opensubtitles.com/api/v1";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// OpenSubtitles requires an identifying UA; browsers can't set one, servers
/// can (the asbplayer fallback rides the browser's own UA instead).
const USER_AGENT: &str = "savi-cloud v1.0";

/// One episode to fetch subtitles for.
#[derive(Debug, Clone, PartialEq)]
pub struct EpisodeQuery {
    /// ISO 639-1 (`es`, `ja`) — OpenSubtitles' `languages` parameter.
    pub lang: String,
    /// TMDB SERIES id (`parent_tmdb_id` upstream).
    pub tmdb_id: i64,
    pub season_number: i32,
    pub episode_number: i32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SubtitleDownload {
    pub file_name: String,
    pub content: String,
}

#[derive(Debug)]
pub enum FetchError {
    /// Searched, nothing there for this episode + language — the UI's
    /// upload-your-own path, not a key or transport problem.
    NotFound,
    /// The KEY hit its daily download quota (406/429 upstream). The caller
    /// marks the key exhausted and rotates.
    Quota,
    /// Transport failure or an unexpected status. Never marks the key — a
    /// blip must not burn a day's quota bookkeeping.
    Upstream(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FetchError::NotFound => write!(f, "no subtitles found"),
            FetchError::Quota => write!(f, "download quota exhausted"),
            FetchError::Upstream(e) => write!(f, "opensubtitles upstream: {e}"),
        }
    }
}

/// The outbound-HTTP seam.
pub trait SubtitleProvider: Send + Sync {
    fn fetch(&self, api_key: &str, query: &EpisodeQuery) -> Result<SubtitleDownload, FetchError>;
}

/// Next UTC midnight after `now_ms` — OpenSubtitles' download-quota reset,
/// i.e. how long an exhausted key stays parked.
pub fn next_utc_midnight_ms(now_ms: i64) -> i64 {
    (now_ms.div_euclid(86_400_000) + 1) * 86_400_000
}

/// The best file of a `/subtitles` search payload:
/// `(file_id, file_name, download_count)`, preferring the most-downloaded
/// entry (crowd-vetted sync), ties keeping API relevance order.
pub fn best_file(body: &serde_json::Value) -> Option<(i64, String, i64)> {
    let mut best: Option<(i64, String, i64)> = None;
    for item in body.get("data")?.as_array()? {
        let attributes = item.get("attributes")?;
        let downloads = attributes.get("download_count").and_then(|v| v.as_i64()).unwrap_or(0);
        for file in attributes.get("files").and_then(|v| v.as_array()).unwrap_or(&Vec::new()) {
            let Some(file_id) = file.get("file_id").and_then(|v| v.as_i64()) else { continue };
            let name = file
                .get("file_name")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{file_id}.srt"));
            if best.as_ref().is_none_or(|(_, _, b)| downloads > *b) {
                best = Some((file_id, name, downloads));
            }
        }
    }
    best
}

/// The real transport: blocking `ureq` (callers wrap in `spawn_blocking`,
/// same as posters/AI).
pub struct UreqOpenSubtitles;

impl SubtitleProvider for UreqOpenSubtitles {
    fn fetch(&self, api_key: &str, query: &EpisodeQuery) -> Result<SubtitleDownload, FetchError> {
        let url = format!(
            "{OPENSUBS_BASE}/subtitles?parent_tmdb_id={}&season_number={}&episode_number={}&languages={}",
            query.tmdb_id,
            query.season_number,
            query.episode_number,
            query.lang.trim().to_lowercase()
        );
        let search = into_json(
            ureq::get(&url)
                .set("Api-Key", api_key)
                .set("User-Agent", USER_AGENT)
                .set("Accept", "application/json")
                .timeout(REQUEST_TIMEOUT)
                .call(),
        )?;
        let Some((file_id, file_name, _)) = best_file(&search) else {
            return Err(FetchError::NotFound);
        };

        // The download call is what the daily quota meters.
        let download = into_json(
            ureq::post(&format!("{OPENSUBS_BASE}/download"))
                .set("Api-Key", api_key)
                .set("User-Agent", USER_AGENT)
                .set("Accept", "application/json")
                .timeout(REQUEST_TIMEOUT)
                .send_json(serde_json::json!({ "file_id": file_id })),
        )?;
        let Some(link) = download.get("link").and_then(|v| v.as_str()) else {
            return Err(FetchError::Upstream("download response carried no link".into()));
        };

        let content = ureq::get(link)
            .timeout(REQUEST_TIMEOUT)
            .call()
            .map_err(|e| FetchError::Upstream(e.to_string()))?
            .into_string()
            .map_err(|e| FetchError::Upstream(e.to_string()))?;
        Ok(SubtitleDownload { file_name, content })
    }
}

/// Shared response handling: 406 and 429 are OpenSubtitles' quota signals;
/// any other non-2xx (and transport failure) is an upstream error.
fn into_json(result: Result<ureq::Response, ureq::Error>) -> Result<serde_json::Value, FetchError> {
    match result {
        Ok(resp) => resp.into_json().map_err(|e| FetchError::Upstream(e.to_string())),
        Err(ureq::Error::Status(406 | 429, _)) => Err(FetchError::Quota),
        Err(ureq::Error::Status(code, _)) => Err(FetchError::Upstream(format!("HTTP {code}"))),
        Err(e) => Err(FetchError::Upstream(e.to_string())),
    }
}

/// What a [`FakeOpenSubtitles`] episode is scripted to do.
#[derive(Debug, Clone)]
pub enum FakeOutcome {
    Content(String),
    NotFound,
    Fail(String),
}

/// Scripted provider for tests. Quota is scripted per KEY (a key either has
/// quota left or doesn't), outcomes per episode; every call is recorded so
/// rotation order is assertable.
#[derive(Default)]
pub struct FakeOpenSubtitles {
    outcomes: HashMap<(i64, i32, i32), FakeOutcome>,
    quota_keys: HashSet<String>,
    calls: Mutex<Vec<(String, EpisodeQuery)>>,
}

impl FakeOpenSubtitles {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_episode(mut self, tmdb_id: i64, season: i32, episode: i32, outcome: FakeOutcome) -> Self {
        self.outcomes.insert((tmdb_id, season, episode), outcome);
        self
    }

    /// This key answers every download with a quota error.
    pub fn with_quota_key(mut self, key: &str) -> Self {
        self.quota_keys.insert(key.to_string());
        self
    }

    /// Every (api_key, query) fetch, in order.
    pub fn calls(&self) -> Vec<(String, EpisodeQuery)> {
        self.calls.lock().unwrap().clone()
    }
}

impl SubtitleProvider for FakeOpenSubtitles {
    fn fetch(&self, api_key: &str, query: &EpisodeQuery) -> Result<SubtitleDownload, FetchError> {
        self.calls.lock().unwrap().push((api_key.to_string(), query.clone()));
        if self.quota_keys.contains(api_key) {
            return Err(FetchError::Quota);
        }
        match self.outcomes.get(&(query.tmdb_id, query.season_number, query.episode_number)) {
            Some(FakeOutcome::Content(content)) => Ok(SubtitleDownload {
                file_name: "fake.srt".into(),
                content: content.clone(),
            }),
            Some(FakeOutcome::Fail(message)) => Err(FetchError::Upstream(message.clone())),
            Some(FakeOutcome::NotFound) | None => Err(FetchError::NotFound),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_utc_midnight_is_the_following_day_boundary() {
        assert_eq!(next_utc_midnight_ms(0), 86_400_000);
        assert_eq!(next_utc_midnight_ms(86_399_999), 86_400_000);
        assert_eq!(next_utc_midnight_ms(86_400_000), 2 * 86_400_000);
        // 2026-07-29T12:00Z → 2026-07-30T00:00Z.
        let noon = 1_785_326_400_000i64;
        let midnight = next_utc_midnight_ms(noon);
        assert_eq!(midnight % 86_400_000, 0);
        assert!(midnight > noon && midnight - noon <= 86_400_000);
    }

    #[test]
    fn best_file_prefers_the_most_downloaded_entry() {
        let body = serde_json::json!({
            "data": [
                { "attributes": { "download_count": 10,
                    "files": [{ "file_id": 1, "file_name": "meh.srt" }] } },
                { "attributes": { "download_count": 900,
                    "files": [{ "file_id": 2, "file_name": "great.srt" }] } },
                { "attributes": { "download_count": 900,
                    "files": [{ "file_id": 3, "file_name": "tied-later.srt" }] } }
            ]
        });
        let (file_id, name, downloads) = best_file(&body).unwrap();
        assert_eq!(file_id, 2, "ties keep API relevance order");
        assert_eq!(name, "great.srt");
        assert_eq!(downloads, 900);
    }

    #[test]
    fn best_file_of_nothing_is_none() {
        assert!(best_file(&serde_json::json!({ "data": [] })).is_none());
        assert!(best_file(&serde_json::json!({})).is_none());
        // A result whose files carry no file_id is unusable.
        assert!(best_file(&serde_json::json!({
            "data": [{ "attributes": { "files": [{ "file_name": "x.srt" }] } }]
        }))
        .is_none());
    }
}
