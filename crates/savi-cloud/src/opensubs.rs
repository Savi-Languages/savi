//! OpenSubtitles subtitle fetch (SV-30 show selector; SV-48 gained a film
//! arm alongside the episode one).
//!
//! The credential is PER-USER (their own consumer key from the `api_keys`
//! table), so unlike the TMDB/AI holders this is not an env-configured
//! `Option` on `AppState` — "no key" is a per-user 412, not a deployment 501.
//! The provider itself is always present; only the transport is swappable
//! (`UreqOpenSubtitles` / `FakeOpenSubtitles`, mirroring `posters.rs`).
//!
//! Flow per title: `GET /subtitles?<query params>` → best file (highest
//! download count) → `POST /download` (this is what the daily quota meters)
//! → fetch the link. An episode's params are `parent_tmdb_id&season_number&
//! episode_number&languages`; a film's are `tmdb_id&languages` only — no
//! season/episode params at all, since OpenSubtitles treats `season_number=0`
//! as a real filter that would match nothing rather than "not an episode".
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

/// One title to fetch subtitles for — a series episode (identified by the
/// series' TMDB id plus season/episode number) or a whole film (identified
/// by the film's own TMDB id alone).
#[derive(Debug, Clone, PartialEq)]
pub enum SubtitleQuery {
    Episode {
        /// ISO 639-1 (`es`, `ja`) — OpenSubtitles' `languages` parameter.
        lang: String,
        /// TMDB SERIES id (`parent_tmdb_id` upstream).
        tmdb_id: i64,
        season_number: i32,
        episode_number: i32,
    },
    Movie {
        /// ISO 639-1 (`es`, `ja`) — OpenSubtitles' `languages` parameter.
        lang: String,
        /// TMDB MOVIE id (`tmdb_id` upstream — films have no
        /// `parent_tmdb_id`/season/episode concept).
        tmdb_id: i64,
    },
}

impl SubtitleQuery {
    pub fn lang(&self) -> &str {
        match self {
            SubtitleQuery::Episode { lang, .. } => lang,
            SubtitleQuery::Movie { lang, .. } => lang,
        }
    }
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
    fn fetch(
        &self,
        api_key: &str,
        query: &SubtitleQuery,
    ) -> Result<SubtitleDownload, FetchError>;
}

/// The `/subtitles` search query parameters for one query, in the exact
/// order they're sent — pulled out of the request builder so tests can
/// inspect exactly what would go over the wire without a network call. The
/// `Movie` arm omits `season_number`/`episode_number` entirely rather than
/// sending zeros: OpenSubtitles treats `season_number=0` as a real filter,
/// which would match nothing.
fn search_params(query: &SubtitleQuery) -> Vec<(&'static str, String)> {
    match query {
        SubtitleQuery::Episode {
            lang,
            tmdb_id,
            season_number,
            episode_number,
        } => vec![
            ("parent_tmdb_id", tmdb_id.to_string()),
            ("season_number", season_number.to_string()),
            ("episode_number", episode_number.to_string()),
            ("languages", lang.trim().to_lowercase()),
        ],
        SubtitleQuery::Movie { lang, tmdb_id } => {
            vec![
                ("tmdb_id", tmdb_id.to_string()),
                ("languages", lang.trim().to_lowercase()),
            ]
        }
    }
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
        let downloads = attributes
            .get("download_count")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        for file in attributes
            .get("files")
            .and_then(|v| v.as_array())
            .unwrap_or(&Vec::new())
        {
            let Some(file_id) = file.get("file_id").and_then(|v| v.as_i64())
            else {
                continue;
            };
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
    fn fetch(
        &self,
        api_key: &str,
        query: &SubtitleQuery,
    ) -> Result<SubtitleDownload, FetchError> {
        let agent = opensubtitles_agent()?;
        let params = search_params(query);
        let query_string = params
            .iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("&");
        let url = format!("{OPENSUBS_BASE}/subtitles?{query_string}");
        let search = into_json(
            agent
                .get(&url)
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
            agent
                .post(&format!("{OPENSUBS_BASE}/download"))
                .set("Api-Key", api_key)
                .set("User-Agent", USER_AGENT)
                .set("Accept", "application/json")
                .timeout(REQUEST_TIMEOUT)
                .send_json(serde_json::json!({ "file_id": file_id })),
        )?;
        let Some(link) = download.get("link").and_then(|v| v.as_str()) else {
            return Err(FetchError::Upstream(
                "download response carried no link".into(),
            ));
        };

        let content = agent
            .get(link)
            .timeout(REQUEST_TIMEOUT)
            .call()
            .map_err(|e| FetchError::Upstream(e.to_string()))?
            .into_string()
            .map_err(|e| FetchError::Upstream(e.to_string()))?;
        Ok(SubtitleDownload { file_name, content })
    }
}

/// Build the OpenSubtitles-only HTTP agent. Production and ordinary local
/// runs connect directly. A local test stack whose network blocks the provider
/// can opt into an HTTP or SOCKS proxy without routing TMDB, AI, or any other
/// backend traffic through it.
fn opensubtitles_agent() -> Result<ureq::Agent, FetchError> {
    let configured = std::env::var("SAVI_OPENSUBTITLES_PROXY").ok();
    agent_with_proxy(configured.as_deref())
}

fn agent_with_proxy(
    proxy_url: Option<&str>,
) -> Result<ureq::Agent, FetchError> {
    let mut builder = ureq::AgentBuilder::new();
    if let Some(proxy_url) =
        proxy_url.map(str::trim).filter(|value| !value.is_empty())
    {
        let proxy = ureq::Proxy::new(proxy_url).map_err(|_| {
            FetchError::Upstream("invalid SAVI_OPENSUBTITLES_PROXY".into())
        })?;
        builder = builder.proxy(proxy);
    }
    Ok(builder.build())
}

/// Shared response handling: 406 and 429 are OpenSubtitles' quota signals;
/// any other non-2xx (and transport failure) is an upstream error.
fn into_json(
    result: Result<ureq::Response, ureq::Error>,
) -> Result<serde_json::Value, FetchError> {
    match result {
        Ok(resp) => resp
            .into_json()
            .map_err(|e| FetchError::Upstream(e.to_string())),
        Err(ureq::Error::Status(406 | 429, _)) => Err(FetchError::Quota),
        Err(ureq::Error::Status(code, _)) => {
            Err(FetchError::Upstream(format!("HTTP {code}")))
        }
        Err(e) => Err(FetchError::Upstream(e.to_string())),
    }
}

/// What a [`FakeOpenSubtitles`] title is scripted to do.
#[derive(Debug, Clone)]
pub enum FakeOutcome {
    Content(String),
    NotFound,
    Fail(String),
}

/// Scripted provider for tests. Quota is scripted per KEY (a key either has
/// quota left or doesn't), outcomes per title; every call is recorded so
/// rotation order is assertable. The outcome key's `Option<(season,
/// episode)>` mirrors [`SubtitleQuery`]'s two shapes — `None` for a film
/// (keyed on tmdb_id alone), `Some` for a series episode.
#[derive(Default)]
pub struct FakeOpenSubtitles {
    outcomes: HashMap<(i64, Option<(i32, i32)>), FakeOutcome>,
    quota_keys: HashSet<String>,
    calls: Mutex<Vec<(String, SubtitleQuery)>>,
}

impl FakeOpenSubtitles {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_episode(
        mut self,
        tmdb_id: i64,
        season: i32,
        episode: i32,
        outcome: FakeOutcome,
    ) -> Self {
        self.outcomes
            .insert((tmdb_id, Some((season, episode))), outcome);
        self
    }

    pub fn with_movie(mut self, tmdb_id: i64, outcome: FakeOutcome) -> Self {
        self.outcomes.insert((tmdb_id, None), outcome);
        self
    }

    /// This key answers every download with a quota error.
    pub fn with_quota_key(mut self, key: &str) -> Self {
        self.quota_keys.insert(key.to_string());
        self
    }

    /// Every (api_key, query) fetch, in order.
    pub fn calls(&self) -> Vec<(String, SubtitleQuery)> {
        self.calls.lock().unwrap().clone()
    }
}

impl SubtitleProvider for FakeOpenSubtitles {
    fn fetch(
        &self,
        api_key: &str,
        query: &SubtitleQuery,
    ) -> Result<SubtitleDownload, FetchError> {
        self.calls
            .lock()
            .unwrap()
            .push((api_key.to_string(), query.clone()));
        if self.quota_keys.contains(api_key) {
            return Err(FetchError::Quota);
        }
        let key = match query {
            SubtitleQuery::Episode {
                tmdb_id,
                season_number,
                episode_number,
                ..
            } => (*tmdb_id, Some((*season_number, *episode_number))),
            SubtitleQuery::Movie { tmdb_id, .. } => (*tmdb_id, None),
        };
        match self.outcomes.get(&key) {
            Some(FakeOutcome::Content(content)) => Ok(SubtitleDownload {
                file_name: "fake.srt".into(),
                content: content.clone(),
            }),
            Some(FakeOutcome::Fail(message)) => {
                Err(FetchError::Upstream(message.clone()))
            }
            Some(FakeOutcome::NotFound) | None => Err(FetchError::NotFound),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn episode_query_still_sends_exactly_the_pre_movie_params() {
        let query = SubtitleQuery::Episode {
            lang: "ES".into(),
            tmdb_id: 70523,
            season_number: 1,
            episode_number: 3,
        };
        assert_eq!(
            search_params(&query),
            vec![
                ("parent_tmdb_id", "70523".to_string()),
                ("season_number", "1".to_string()),
                ("episode_number", "3".to_string()),
                ("languages", "es".to_string()),
            ]
        );
    }

    #[test]
    fn movie_query_omits_season_and_episode_entirely() {
        let query = SubtitleQuery::Movie {
            lang: "ES".into(),
            tmdb_id: 1417,
        };
        let params = search_params(&query);
        assert_eq!(
            params,
            vec![
                ("tmdb_id", "1417".to_string()),
                ("languages", "es".to_string())
            ]
        );
        // The single most important property of this task: no zeros, no
        // params at all — OpenSubtitles would treat season_number=0 as a
        // real filter and match nothing.
        assert!(!params
            .iter()
            .any(|(k, _)| *k == "season_number" || *k == "episode_number"));
    }

    #[test]
    fn lang_reads_through_either_arm() {
        let episode = SubtitleQuery::Episode {
            lang: "ja".into(),
            tmdb_id: 1,
            season_number: 1,
            episode_number: 1,
        };
        let movie = SubtitleQuery::Movie {
            lang: "ja".into(),
            tmdb_id: 1,
        };
        assert_eq!(episode.lang(), "ja");
        assert_eq!(movie.lang(), "ja");
    }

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
                    "files": [{ "file_id": 3,
                         "file_name": "tied-later.srt" }] } }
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

    #[test]
    fn provider_proxy_is_optional_and_rejects_invalid_schemes() {
        assert!(agent_with_proxy(None).is_ok());
        assert!(agent_with_proxy(Some("  ")).is_ok());
        assert!(matches!(
            agent_with_proxy(Some("ftp://127.0.0.1:19080")),
            Err(FetchError::Upstream(message)) if message == "invalid \
                 SAVI_OPENSUBTITLES_PROXY"
        ));
    }
}
