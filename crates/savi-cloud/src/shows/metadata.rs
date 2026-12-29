use super::{
    EpisodeMeta, HashMap, MediaMetaProvider, MetaError, MovieDetail,
    SeasonMeta, ShowDetail, ShowHit, REQUEST_TIMEOUT, TMDB_BASE,
    TMDB_IMAGE_BASE,
};

/// The real transport (blocking ureq; handlers wrap in `spawn_blocking`).
pub struct UreqMediaMeta;

impl MediaMetaProvider for UreqMediaMeta {
    fn search_tv(
        &self,
        token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError> {
        let url = format!(
            "{TMDB_BASE}/search/tv?query={}&include_adult=false&page=1",
            urlencode(query)
        );
        Ok(parse_search(&tmdb_get(token, &url)?))
    }

    fn search_movie(
        &self,
        token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError> {
        let url = format!(
            "{TMDB_BASE}/search/movie?query={}&include_adult=false&page=1",
            urlencode(query)
        );
        Ok(parse_movie_search(&tmdb_get(token, &url)?))
    }

    fn show_detail(
        &self,
        token: &str,
        tmdb_id: i64,
    ) -> Result<ShowDetail, MetaError> {
        let url = format!(
            "{TMDB_BASE}/tv/{tmdb_id}?append_to_response=alternative_titles"
        );
        let body = tmdb_get(token, &url)?;
        parse_detail(&body).ok_or(MetaError::NotFound)
    }

    fn movie_detail(
        &self,
        token: &str,
        tmdb_id: i64,
    ) -> Result<MovieDetail, MetaError> {
        let body = tmdb_get(token, &format!("{TMDB_BASE}/movie/{tmdb_id}"))?;
        parse_movie_detail(&body).ok_or(MetaError::NotFound)
    }

    fn season(
        &self,
        token: &str,
        tmdb_id: i64,
        season_number: i32,
    ) -> Result<Vec<EpisodeMeta>, MetaError> {
        let body = tmdb_get(
            token,
            &format!("{TMDB_BASE}/tv/{tmdb_id}/season/{season_number}"),
        )?;
        let episodes = parse_season(&body);
        if episodes.is_empty() {
            Err(MetaError::NotFound)
        } else {
            Ok(episodes)
        }
    }
}

fn tmdb_get(token: &str, url: &str) -> Result<serde_json::Value, MetaError> {
    let resp = ureq::get(url)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Accept", "application/json")
        .timeout(REQUEST_TIMEOUT)
        .call();
    match resp {
        Ok(r) => r
            .into_json()
            .map_err(|e| MetaError::Upstream(e.to_string())),
        Err(ureq::Error::Status(404, _)) => Err(MetaError::NotFound),
        Err(ureq::Error::Status(code, _)) => {
            Err(MetaError::Upstream(format!("TMDB HTTP {code}")))
        }
        Err(e) => Err(MetaError::Upstream(e.to_string())),
    }
}

/// TMDB search payload → hits (TV field names: `name` / `first_air_date`).
pub fn parse_search(body: &serde_json::Value) -> Vec<ShowHit> {
    let Some(results) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    results
        .iter()
        .filter_map(|r| {
            Some(ShowHit {
                tmdb_id: r.get("id").and_then(|v| v.as_i64())?,
                title: r.get("name").and_then(|v| v.as_str())?.to_string(),
                year: year_of(r.get("first_air_date")),
                poster_path: r
                    .get("poster_path")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
            })
        })
        .collect()
}

/// TMDB movie search payload → hits (movie field names: `title` /
/// `release_date`, vs. TV's `name` / `first_air_date`).
pub fn parse_movie_search(body: &serde_json::Value) -> Vec<ShowHit> {
    let Some(results) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    results
        .iter()
        .filter_map(|r| {
            Some(ShowHit {
                tmdb_id: r.get("id").and_then(|v| v.as_i64())?,
                title: r.get("title").and_then(|v| v.as_str())?.to_string(),
                year: year_of(r.get("release_date")),
                poster_path: r
                    .get("poster_path")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
            })
        })
        .collect()
}

/// TMDB `/tv/{id}` payload → detail (genre NAMES live here; search only has
/// ids, which is why the season endpoint owns genres + rating).
pub fn parse_detail(body: &serde_json::Value) -> Option<ShowDetail> {
    Some(ShowDetail {
        tmdb_id: body.get("id").and_then(|v| v.as_i64())?,
        title: body.get("name").and_then(|v| v.as_str())?.to_string(),
        year: year_of(body.get("first_air_date")),
        poster_path: body
            .get("poster_path")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        rating: body
            .get("vote_average")
            .and_then(|v| v.as_f64())
            .filter(|r| *r > 0.0),
        genres: body
            .get("genres")
            .and_then(|v| v.as_array())
            .map(|genres| {
                genres
                    .iter()
                    .filter_map(|g| g.get("name").and_then(|v| v.as_str()))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        season_count: body
            .get("number_of_seasons")
            .and_then(|v| v.as_i64())
            .unwrap_or(0) as i32,
        aliases: body
            .get("original_name")
            .and_then(|v| v.as_str())
            .into_iter()
            .chain(
                body.pointer("/alternative_titles/results")
                    .and_then(|v| v.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.get("title").and_then(|v| v.as_str())),
            )
            .map(str::to_string)
            .collect(),
        seasons: body
            .get("seasons")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter_map(|v| {
                Some(SeasonMeta {
                    season_number: v.get("season_number")?.as_i64()? as i32,
                    name: v
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    episode_count: v
                        .get("episode_count")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0) as i32,
                    air_date: v
                        .get("air_date")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                })
            })
            .collect(),
    })
}

/// TMDB `/movie/{id}` payload → detail (movie field names: `title` /
/// `release_date` / `runtime`, vs. TV's `name` / `first_air_date` / a season
/// list). `runtime` is minutes and frequently null, same posture as an
/// episode's runtime.
pub fn parse_movie_detail(body: &serde_json::Value) -> Option<MovieDetail> {
    Some(MovieDetail {
        tmdb_id: body.get("id").and_then(|v| v.as_i64())?,
        title: body.get("title").and_then(|v| v.as_str())?.to_string(),
        year: year_of(body.get("release_date")),
        poster_path: body
            .get("poster_path")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        rating: body
            .get("vote_average")
            .and_then(|v| v.as_f64())
            .filter(|r| *r > 0.0),
        genres: body
            .get("genres")
            .and_then(|v| v.as_array())
            .map(|genres| {
                genres
                    .iter()
                    .filter_map(|g| g.get("name").and_then(|v| v.as_str()))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        runtime_minutes: body
            .get("runtime")
            .and_then(|v| v.as_f64())
            .filter(|r| *r > 0.0),
    })
}

/// TMDB `/tv/{id}/season/{n}` payload → per-episode metadata.
pub fn parse_season(body: &serde_json::Value) -> Vec<EpisodeMeta> {
    let Some(episodes) = body.get("episodes").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    episodes
        .iter()
        .filter_map(|e| {
            Some(EpisodeMeta {
                episode_number: e
                    .get("episode_number")
                    .and_then(|v| v.as_i64())?
                    as i32,
                air_date: e
                    .get("air_date")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                overview: e
                    .get("overview")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string),
                name: e
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                runtime_minutes: e
                    .get("runtime")
                    .and_then(|v| v.as_f64())
                    .filter(|r| *r > 0.0),
            })
        })
        .collect()
}

fn year_of(date: Option<&serde_json::Value>) -> Option<i32> {
    date.and_then(|v| v.as_str())
        .and_then(|d| d.get(0..4))
        .and_then(|y| y.parse().ok())
}

fn urlencode(s: &str) -> String {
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

pub(super) fn cdn_url(path: Option<&str>) -> Option<String> {
    path.map(|p| format!("{TMDB_IMAGE_BASE}{p}"))
}

/// Scripted metadata provider for tests.
#[derive(Default)]
pub struct FakeShowMeta {
    hits: HashMap<String, Vec<ShowHit>>,
    shows: HashMap<i64, ShowDetail>,
    seasons: HashMap<(i64, i32), Vec<EpisodeMeta>>,
    movie_hits: HashMap<String, Vec<ShowHit>>,
    movies: HashMap<i64, MovieDetail>,
}

impl FakeShowMeta {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_hits(mut self, query: &str, hits: Vec<ShowHit>) -> Self {
        self.hits.insert(query.to_string(), hits);
        self
    }

    pub fn with_show(mut self, detail: ShowDetail) -> Self {
        self.shows.insert(detail.tmdb_id, detail);
        self
    }

    pub fn with_season(
        mut self,
        tmdb_id: i64,
        season_number: i32,
        episodes: Vec<EpisodeMeta>,
    ) -> Self {
        self.seasons.insert((tmdb_id, season_number), episodes);
        self
    }

    pub fn with_movie_hits(mut self, query: &str, hits: Vec<ShowHit>) -> Self {
        self.movie_hits.insert(query.to_string(), hits);
        self
    }

    pub fn with_movie(mut self, detail: MovieDetail) -> Self {
        self.movies.insert(detail.tmdb_id, detail);
        self
    }
}

impl MediaMetaProvider for FakeShowMeta {
    fn search_tv(
        &self,
        _token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError> {
        Ok(self.hits.get(query).cloned().unwrap_or_default())
    }

    fn search_movie(
        &self,
        _token: &str,
        query: &str,
    ) -> Result<Vec<ShowHit>, MetaError> {
        Ok(self.movie_hits.get(query).cloned().unwrap_or_default())
    }

    fn show_detail(
        &self,
        _token: &str,
        tmdb_id: i64,
    ) -> Result<ShowDetail, MetaError> {
        self.shows.get(&tmdb_id).cloned().ok_or(MetaError::NotFound)
    }

    fn movie_detail(
        &self,
        _token: &str,
        tmdb_id: i64,
    ) -> Result<MovieDetail, MetaError> {
        self.movies
            .get(&tmdb_id)
            .cloned()
            .ok_or(MetaError::NotFound)
    }

    fn season(
        &self,
        _token: &str,
        tmdb_id: i64,
        season_number: i32,
    ) -> Result<Vec<EpisodeMeta>, MetaError> {
        self.seasons
            .get(&(tmdb_id, season_number))
            .cloned()
            .ok_or(MetaError::NotFound)
    }
}

// ── Handlers: metadata ───────────────────────────────────────────────────
