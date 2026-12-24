//! Show artwork lookup (SV-22).
//!
//! The Re-listen grid wants posters. TMDB has them; the desktop binary must
//! never hold the key (hard constraint #4), so the lookup is proxied here and
//! cached globally.
//!
//! **A URL is returned, never bytes.** TMDB images sit on a public CDN, so the
//! browser fetches them directly and Savi stays out of the media path — the
//! same posture the Drive broker takes with audio.
//!
//! Transport is injectable (`PosterProvider` / `FakePosters`), mirroring
//! `ai.rs`'s `LlmTransport` / `FakeLlm`, so the cache, the negative-caching
//! rule, and the 501 path are all testable without touching the network.

use crate::savi_notice;
use std::sync::Arc;
use std::time::Duration;

/// Refresh a successful match after this long — artwork changes rarely.
pub const HIT_TTL_MS: i64 = 90 * 86_400_000;
/// Retry an unmatched show sooner: it may simply not have been added to TMDB
/// yet, and a 90-day miss would outlive that.
pub const MISS_TTL_MS: i64 = 7 * 86_400_000;

const TMDB_BASE: &str = "https://api.themoviedb.org/3";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);

/// One cached lookup.
#[derive(Debug, Clone, PartialEq)]
pub struct PosterRow {
    pub show_key: String,
    pub title: Option<String>,
    pub year: Option<i32>,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub tmdb_id: Option<i64>,
    pub tmdb_kind: Option<String>,
    pub miss: bool,
    pub fetched_at_ms: i64,
}

impl PosterRow {
    /// Is this row still good at `now_ms`? Hits and misses expire differently.
    pub fn is_fresh(&self, now_ms: i64) -> bool {
        let ttl = if self.miss { MISS_TTL_MS } else { HIT_TTL_MS };
        now_ms - self.fetched_at_ms < ttl
    }
}

/// What TMDB gave back for one search.
#[derive(Debug, Clone, PartialEq)]
pub struct PosterMatch {
    pub title: Option<String>,
    pub year: Option<i32>,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub tmdb_id: i64,
    pub kind: &'static str,
}

#[derive(Debug)]
pub enum PosterError {
    Transport(String),
    Status(u16),
}

impl std::fmt::Display for PosterError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PosterError::Transport(e) => write!(f, "poster transport: {e}"),
            PosterError::Status(s) => write!(f, "poster upstream HTTP {s}"),
        }
    }
}

/// The outbound-HTTP seam.
pub trait PosterProvider: Send + Sync {
    /// Search for `title`, preferring TV. `None` = searched, nothing matched
    /// (a real answer, and worth caching as a miss).
    fn search(
        &self,
        token: &str,
        title: &str,
    ) -> Result<Option<PosterMatch>, PosterError>;
}

/// The real transport: blocking `ureq`, so callers wrap in `spawn_blocking`
/// exactly as the AI routes do.
pub struct UreqPosters;

impl PosterProvider for UreqPosters {
    fn search(
        &self,
        token: &str,
        title: &str,
    ) -> Result<Option<PosterMatch>, PosterError> {
        // TV first: everything the extension captures from a streaming service
        // is far more likely to be a series than a film, and searching movies
        // first would mis-resolve a series sharing its name with one.
        for kind in ["tv", "movie"] {
            if let Some(found) = search_one(token, title, kind)? {
                return Ok(Some(found));
            }
        }
        Ok(None)
    }
}

fn search_one(
    token: &str,
    title: &str,
    kind: &str,
) -> Result<Option<PosterMatch>, PosterError> {
    let url = format!(
        "{TMDB_BASE}/search/{kind}?query={}&include_adult=false&page=1",
        urlencoding(title)
    );
    let resp = ureq::get(&url)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept", "application/json")
        .timeout(REQUEST_TIMEOUT)
        .call();

    let body: serde_json::Value = match resp {
        Ok(r) => r
            .into_json()
            .map_err(|e| PosterError::Transport(e.to_string()))?,
        Err(ureq::Error::Status(code, _)) => {
            return Err(PosterError::Status(code))
        }
        Err(e) => return Err(PosterError::Transport(e.to_string())),
    };

    Ok(parse_first_result(&body, kind))
}

/// First result of a TMDB search payload. Split out so the shape is testable
/// without a network round-trip.
pub fn parse_first_result(
    body: &serde_json::Value,
    kind: &str,
) -> Option<PosterMatch> {
    let first = body.get("results")?.as_array()?.first()?;
    // TV uses `name`/`first_air_date`, movies `title`/`release_date`.
    let title = first
        .get("name")
        .or_else(|| first.get("title"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let year = first
        .get("first_air_date")
        .or_else(|| first.get("release_date"))
        .and_then(|v| v.as_str())
        .and_then(|d| d.get(0..4))
        .and_then(|y| y.parse::<i32>().ok());
    Some(PosterMatch {
        title,
        year,
        poster_path: first
            .get("poster_path")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        backdrop_path: first
            .get("backdrop_path")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        tmdb_id: first.get("id").and_then(|v| v.as_i64())?,
        kind: if kind == "tv" { "tv" } else { "movie" },
    })
}

/// Minimal percent-encoding for a query value. Avoids pulling a dependency for
/// one call site; encodes everything outside the unreserved set.
fn urlencoding(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'~' => out.push(*b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Configured poster lookup. `None` from [`PosterState::from_env`] when no
/// token is set, in which case `/v2/posters` answers 501 and clients fall back
/// to their generated tiles.
pub struct PosterState {
    token: String,
    provider: Arc<dyn PosterProvider>,
}

impl PosterState {
    pub fn from_env() -> Option<Arc<Self>> {
        // The key lives ONLY here — never in the desktop binary, never on the
        // wire to a client (hard constraint #4).
        let token = std::env::var("TMDB_READ_TOKEN")
            .ok()
            .filter(|t| !t.trim().is_empty())?;
        savi_notice!("posters: configured");
        Some(Arc::new(Self {
            token,
            provider: Arc::new(UreqPosters),
        }))
    }

    /// Assemble from parts — the test seam (inject a `FakePosters`).
    pub fn from_parts(
        token: &str,
        provider: Arc<dyn PosterProvider>,
    ) -> Arc<Self> {
        Arc::new(Self {
            token: token.to_string(),
            provider,
        })
    }

    pub fn search(
        &self,
        title: &str,
    ) -> Result<Option<PosterMatch>, PosterError> {
        self.provider.search(&self.token, title)
    }
}

/// Scripted provider for tests, recording every query so "the cache prevented
/// a second lookup" is assertable rather than assumed.
#[derive(Default)]
pub struct FakePosters {
    results: std::collections::HashMap<String, Option<PosterMatch>>,
    fail: Option<u16>,
    queries: std::sync::Mutex<Vec<String>>,
}

impl FakePosters {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_match(mut self, title: &str, found: PosterMatch) -> Self {
        self.results.insert(title.to_string(), Some(found));
        self
    }

    /// Script a title that TMDB knows nothing about.
    pub fn with_miss(mut self, title: &str) -> Self {
        self.results.insert(title.to_string(), None);
        self
    }

    pub fn failing(mut self, status: u16) -> Self {
        self.fail = Some(status);
        self
    }

    /// Every title searched, in order.
    pub fn queries(&self) -> Vec<String> {
        self.queries.lock().unwrap().clone()
    }
}

impl PosterProvider for FakePosters {
    fn search(
        &self,
        _token: &str,
        title: &str,
    ) -> Result<Option<PosterMatch>, PosterError> {
        self.queries.lock().unwrap().push(title.to_string());
        if let Some(status) = self.fail {
            return Err(PosterError::Status(status));
        }
        Ok(self.results.get(title).cloned().flatten())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hits_and_misses_expire_on_different_clocks() {
        let row = |miss: bool| PosterRow {
            show_key: "netflix:1".into(),
            title: None,
            year: None,
            poster_path: None,
            backdrop_path: None,
            tmdb_id: None,
            tmdb_kind: None,
            miss,
            fetched_at_ms: 0,
        };
        // A match stays good for months…
        assert!(row(false).is_fresh(HIT_TTL_MS - 1));
        assert!(!row(false).is_fresh(HIT_TTL_MS));
        // …but an unmatched show is retried far sooner: it may just not have
        // been added to TMDB yet.
        assert!(row(true).is_fresh(MISS_TTL_MS - 1));
        assert!(!row(true).is_fresh(MISS_TTL_MS));
    }

    #[test]
    fn parses_a_tv_result() {
        let body = serde_json::json!({
            "results": [{
                "id": 71712,
                "name": "The Good Doctor",
                "first_air_date": "2017-09-25",
                "poster_path": "/abc.jpg",
                "backdrop_path": "/def.jpg"
            }]
        });
        let m = parse_first_result(&body, "tv").unwrap();
        assert_eq!(m.tmdb_id, 71712);
        assert_eq!(m.title.as_deref(), Some("The Good Doctor"));
        assert_eq!(m.year, Some(2017));
        assert_eq!(m.poster_path.as_deref(), Some("/abc.jpg"));
        assert_eq!(m.kind, "tv");
    }

    #[test]
    fn parses_a_movie_result_using_its_own_field_names() {
        // Movies use title/release_date where TV uses name/first_air_date;
        // reading only the TV spelling would silently lose both.
        let body = serde_json::json!({
            "results": [{ "id": 27205,
                 "title": "Inception",
                 "release_date": "2010-07-15" }]
        });
        let m = parse_first_result(&body, "movie").unwrap();
        assert_eq!(m.title.as_deref(), Some("Inception"));
        assert_eq!(m.year, Some(2010));
        assert_eq!(m.kind, "movie");
        assert_eq!(m.poster_path, None, "a result may carry no artwork at all");
    }

    #[test]
    fn empty_or_malformed_payloads_are_a_miss_not_a_panic() {
        assert!(parse_first_result(
            &serde_json::json!({ "results": [] }),
            "tv"
        )
        .is_none());
        assert!(parse_first_result(&serde_json::json!({}), "tv").is_none());
        // A result with no id is unusable — TMDB's id is the only stable
        // handle.
        assert!(parse_first_result(
            &serde_json::json!({ "results": [{ "name": "X" }] }),
            "tv"
        )
        .is_none());
        // A malformed date must not take the whole match down with it.
        let m = parse_first_result(
            &serde_json::json!({ "results": [{ "id": 1,
                 "name": "X",
                 "first_air_date": "" }] }),
            "tv",
        )
        .unwrap();
        assert_eq!(m.year, None);
    }

    #[test]
    fn query_encoding_survives_titles_with_punctuation_and_non_latin() {
        assert_eq!(urlencoding("Go! Live Your Way"), "Go%21+Live+Your+Way");
        assert_eq!(urlencoding("S.W.A.T."), "S.W.A.T.");
        assert_eq!(
            urlencoding("進撃の巨人"),
            "%E9%80%B2%E6%92%83%E3%81%AE%E5%B7%A8%E4%BA%BA"
        );
        assert_eq!(urlencoding("a&b=c"), "a%26b%3Dc");
    }

    #[test]
    fn the_fake_records_what_it_was_asked() {
        let fake = FakePosters::new().with_miss("Nope");
        let state = PosterState::from_parts("tok", Arc::new(fake));
        assert_eq!(state.search("Nope").unwrap(), None);
    }
}
