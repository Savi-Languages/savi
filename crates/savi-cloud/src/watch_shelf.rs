//! On-demand Review shelf. The show/episode summaries never include subtitle
//! text. A practice session opens one bounded page from the chosen episode.
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    watch_review::WatchItem,
    AppState,
};
use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Params {
    lang: String,
    #[serde(default)]
    shows: bool,
    show: Option<String>,
    episode: Option<String>,
    after: Option<String>,
    ids: Option<String>,
    q: Option<String>,
    #[serde(default)]
    all: bool,
    limit: Option<usize>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Cursor {
    Show(String),
    Episode(String, String, String),
    Item(i64, i64, String),
}

pub struct BrowseQuery {
    pub lang: String,
    pub shows: bool,
    pub show: Option<String>,
    pub episode: Option<String>,
    pub query: String,
    pub all: bool,
    pub limit: usize,
    pub after: Option<Cursor>,
    pub ids: Option<Vec<String>>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Episode {
    pub key: String,
    pub show: String,
    pub title: String,
    pub saved: i64,
    pub ready: i64,
    pub next_due: Option<i64>,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub preparing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shows: Option<Vec<String>>,
    pub episodes: Vec<Episode>,
    pub items: Vec<WatchItem>,
    pub next: Option<String>,
}

fn search_key(text: &str) -> String {
    let normalized = unicase::UniCase::unicode(text.nfkc().collect::<String>())
        .to_folded_case();
    normalized
        .split(|c: char| {
            c.is_whitespace() || matches!(c, '\0' | '.' | '_' | '-')
        })
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

// Sort episode 2 before episode 10 regardless of the database locale.
// Digits keep their full precision even in a long imported title.
pub(super) fn sort_key(text: &str) -> String {
    use std::fmt::Write;
    let text = search_key(text);
    let mut key = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if !c.is_ascii_digit() {
            key.push(c);
            continue;
        }
        let mut digits = c.to_string();
        while let Some(digit) = chars.next_if(char::is_ascii_digit) {
            digits.push(digit);
        }
        let significant = digits.trim_start_matches('0');
        let _ = write!(key, "\u{1}{:08}{significant}", significant.len());
    }
    key
}
fn source_key(id: &str) -> &str {
    if let Some((prefix, passage)) = id.rsplit_once(':') {
        if prefix
            .strip_prefix("reading:")
            .is_some_and(|s| !s.is_empty() && !s.contains(':'))
            && !passage.is_empty()
            && passage.bytes().all(|c| c.is_ascii_digit())
        {
            return prefix;
        }
    }
    id
}
fn show(item: &WatchItem) -> &str {
    if item.show.trim().is_empty() {
        "Other watching"
    } else {
        item.show.trim()
    }
}
fn title(item: &WatchItem) -> &str {
    if item.episode_title.trim().is_empty() {
        "Saved moments"
    } else {
        item.episode_title.trim()
    }
}
fn ready_at(item: &WatchItem) -> Option<i64> {
    if item.state == "scheduled" {
        Some(item.due_at_ms)
    } else if item.kind == "discovery" {
        None
    } else {
        Some(0)
    }
}
// Match the original watching and Reading media labels only when both the
// named show and the explicit season/episode agree. Keep playback IDs intact.
fn identity(item: &WatchItem) -> (String, String) {
    static NUMBER: std::sync::LazyLock<fancy_regex::Regex> =
        std::sync::LazyLock::new(|| {
            fancy_regex::Regex::new(concat!(
                r"(?i)^(?:(.+?)\s+)?s([0-9]{1,3})e([0-9]{1,4})",
                r"(?:\s+episode\s+([0-9]{1,4}))?$",
            ))
            .unwrap()
        });
    let show = show(item);
    let title = title(item);
    if !matches!(
        show.to_lowercase().as_str(),
        "other watching" | "reading" | "unknown show"
    ) {
        if let Ok(Some(number)) = NUMBER.captures(title) {
            let season: u16 = number[2].parse().unwrap();
            let episode: u16 = number[3].parse().unwrap();
            let matching_show = number.get(1).is_none_or(|v| {
                v.as_str().to_lowercase() == show.to_lowercase()
            });
            let matching_number = number.get(4).is_none_or(|v| {
                v.as_str().parse::<u16>().ok() == Some(episode)
            });
            if matching_show && matching_number {
                let marker = format!("S{season:02}E{episode:02}");
                return (
                    json!(["numbered", marker]).to_string(),
                    format!("{show} {marker}"),
                );
            }
        }
    }
    (
        json!(["source", source_key(&item.episode_id)]).to_string(),
        title.to_owned(),
    )
}
#[cfg(feature = "postgres")]
pub(super) fn db_label(text: &str) -> String {
    // Map the two lowest code points to ordered, prefix-free pairs. This
    // preserves binary cursor order and lets ordinary labels stay readable.
    text.replace('\u{1}', "\u{1}\u{2}")
        .replace('\0', "\u{1}\u{1}")
}
#[cfg(feature = "postgres")]
pub(super) fn display_label(text: &str) -> String {
    text.replace("\u{1}\u{1}", "\0")
        .replace("\u{1}\u{2}", "\u{1}")
}
// The app can retry a subtitle action after its initial POST. Until then
// the unsaved bookmark is neither a practice card nor an episode entry.
fn uncommitted_bookmark(item: &WatchItem) -> bool {
    item.kind == "bookmark"
        && item.state == "bookmark"
        && item.bookmarked == Some(false)
        && item.feedback.is_none()
}
#[cfg(feature = "postgres")]
pub(super) fn projection(item: &WatchItem) -> Value {
    let (key, title) = identity(item);
    json!({
        "lang": db_label(&item.lang), "show": db_label(show(item)),
        "episodeKey": key,
        "sortShow": sort_key(show(item)), "sortTitle": sort_key(&title),
        "search": search_key(&format!("{} {title}", show(item))),
        "episodeTitle": db_label(&title), "focus": db_label(item.focus.trim()),
        "lineStartMs": item.line_start_ms, "createdAtMs": item.created_at_ms,
        "readyAtMs": ready_at(item), "dueAtMs": item.due_at_ms,
        "state": item.state, "dismissed": item.dismissed,
        "bookmarked": item.bookmarked,
        "uncommitted": uncommitted_bookmark(item),
        "feedback": item.feedback,
        "learningKind": item.learning_kind, "schedule": item.schedule,
        "admittedAtMs": item.admitted_at_ms,
    })
}

impl TryFrom<Params> for BrowseQuery {
    type Error = ApiError;
    fn try_from(p: Params) -> Result<Self, Self::Error> {
        if p.lang.is_empty()
            || p.lang.len() > 20
            || p.show.as_ref().is_some_and(|v| v.len() > 512)
            || p.episode
                .as_ref()
                .is_some_and(|v| v.is_empty() || v.len() > 2048)
            || p.q.as_ref().is_some_and(|v| v.len() > 512)
            || (p.shows && p.show.is_some())
            || (p.episode.is_some() && p.show.is_none())
            || p.after.as_ref().is_some_and(|v| v.len() > 4096)
        {
            return Err(ApiError::bad_request("Invalid episode selection"));
        }
        let ids: Option<Vec<String>> = p
            .ids
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|_| ApiError::bad_request("Invalid review item IDs"))?;
        if ids.as_ref().is_some_and(|ids| {
            p.episode.is_none()
                || ids.len() > 32
                || ids.iter().any(|id| id.is_empty() || id.len() > 128)
        }) {
            return Err(ApiError::bad_request("Invalid review item set"));
        }
        let after: Option<Cursor> = p
            .after
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|_| ApiError::bad_request("Invalid episode page"))?;
        if !matches!(
            (&after, p.shows, p.episode.is_some()),
            (None, _, _)
                | (Some(Cursor::Show(_)), true, false)
                | (Some(Cursor::Episode(..)), false, false)
                | (Some(Cursor::Item(..)), false, true)
        ) {
            return Err(ApiError::bad_request(
                "Invalid page for this selection",
            ));
        }
        Ok(Self {
            lang: p.lang,
            shows: p.shows,
            show: p.show,
            episode: p.episode,
            query: search_key(p.q.as_deref().unwrap_or_default()),
            all: p.all,
            limit: p.limit.unwrap_or(12).clamp(1, 32),
            after,
            ids,
        })
    }
}
impl BrowseQuery {
    pub fn in_memory(&self, items: Vec<WatchItem>, now: i64) -> Page {
        let known: HashSet<String> = items
            .iter()
            .filter(|i| {
                i.lang == self.lang
                    && i.feedback.as_deref() == Some("already_known")
            })
            .map(|i| i.focus.trim().to_owned())
            .filter(|f| !f.is_empty())
            .collect();
        let mut cards = Vec::new();
        let mut groups = BTreeMap::new();
        for item in items {
            if item.lang != self.lang
                || item.dismissed
                || uncommitted_bookmark(&item)
                || item.feedback.as_deref() == Some("already_known")
                || known.contains(item.focus.trim())
                || self.show.as_ref().is_some_and(|s| s != show(&item))
            {
                continue;
            }
            let (key, title) = identity(&item);
            let when = ready_at(&item);
            let ready = when.is_some_and(|at| at <= now);
            if let Some(selected) = &self.episode {
                if selected == &key
                    && ready
                    && self
                        .ids
                        .as_ref()
                        .is_none_or(|ids| ids.contains(&item.id))
                {
                    cards.push(item);
                }
                continue;
            }
            let entry = groups
                .entry((show(&item).to_owned(), key.to_owned()))
                .or_insert_with(|| Episode {
                    key: key.to_owned(),
                    show: show(&item).to_owned(),
                    title: title.clone(),
                    ready: 0,
                    saved: 0,
                    next_due: None,
                });
            if (sort_key(&title), &title)
                < (sort_key(&entry.title), &entry.title)
            {
                entry.title = title;
            }
            entry.saved += 1;
            entry.ready += i64::from(ready);
            if let Some(next) = when.filter(|at| *at > now) {
                entry.next_due =
                    Some(entry.next_due.map_or(next, |old| old.min(next)));
            }
        }
        let mut page = Page::default();
        if self.episode.is_some() {
            cards.sort_by(|a, b| {
                (a.line_start_ms, a.created_at_ms, &a.id).cmp(&(
                    b.line_start_ms,
                    b.created_at_ms,
                    &b.id,
                ))
            });
            let after = match &self.after {
                Some(Cursor::Item(start, created, id)) => {
                    Some((*start, *created, id.as_str()))
                }
                _ => None,
            };
            page.items = cards
                .into_iter()
                .filter(|i| {
                    after.is_none_or(|cursor| {
                        (i.line_start_ms, i.created_at_ms, i.id.as_str())
                            > cursor
                    })
                })
                .take(self.limit + 1)
                .collect();
        } else {
            let mut episodes: Vec<_> = groups
                .into_values()
                .filter(|e| {
                    (self.all || e.ready > 0)
                        && search_key(&format!("{} {}", e.show, e.title))
                            .contains(&self.query)
                })
                .collect();
            let order = |show: &str, title: &str, key: &str| {
                (
                    sort_key(show),
                    show.to_owned(),
                    sort_key(title),
                    title.to_owned(),
                    key.to_owned(),
                )
            };
            episodes.sort_by_cached_key(|e| order(&e.show, &e.title, &e.key));
            if self.shows {
                let mut names =
                    episodes.into_iter().map(|e| e.show).collect::<Vec<_>>();
                names.dedup();
                let after = match &self.after {
                    Some(Cursor::Show(s)) => Some((sort_key(s), s.as_str())),
                    _ => None,
                };
                page.shows = Some(
                    names
                        .into_iter()
                        .filter(|s| {
                            after
                                .as_ref()
                                .is_none_or(|a| (sort_key(s), s.as_str()) > *a)
                        })
                        .take(self.limit + 1)
                        .collect(),
                );
                page.finish(self.limit);
                return page;
            }
            let after = match &self.after {
                Some(Cursor::Episode(show, title, key)) => {
                    Some(order(show, title, key))
                }
                _ => None,
            };
            page.episodes = episodes
                .into_iter()
                .filter(|e| {
                    after.as_ref().is_none_or(|cursor| {
                        order(&e.show, &e.title, &e.key) > *cursor
                    })
                })
                .take(self.limit + 1)
                .collect();
        }
        page.finish(self.limit);
        page
    }
}
impl Page {
    pub fn finish(&mut self, limit: usize) {
        let cursor = if let Some(names) =
            self.shows.as_mut().filter(|s| s.len() > limit)
        {
            names.truncate(limit);
            names.last().cloned().map(Cursor::Show)
        } else if self.episodes.len() > limit {
            self.episodes.truncate(limit);
            self.episodes.last().map(|e| {
                Cursor::Episode(e.show.clone(), e.title.clone(), e.key.clone())
            })
        } else if self.items.len() > limit {
            self.items.truncate(limit);
            self.items.last().map(|i| {
                Cursor::Item(i.line_start_ms, i.created_at_ms, i.id.clone())
            })
        } else {
            None
        };
        self.next = cursor.and_then(|c| serde_json::to_string(&c).ok());
    }
}
/// A capability probe from the Review menu never queries the account shelf.
pub async fn available(_: AuthUser) -> axum::http::StatusCode {
    axum::http::StatusCode::NO_CONTENT
}

pub async fn browse(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(params): Query<Params>,
) -> ApiResult<Json<Page>> {
    let query = BrowseQuery::try_from(params)?;
    Ok(Json(
        s.store
            .watch_review_browse(&user, &query, savi_core::event::now_ms())
            .await?,
    ))
}
pub async fn activity(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Value>> {
    let settings = s.store.settings(&user).await?;
    let vocabulary_owned = settings
        .get("saviVocabularyBootstrapped")
        .is_some_and(|r| r.value == true);
    let events: Vec<Value> = if vocabulary_owned {
        Vec::new()
    } else {
        s.store
            .watch_context_recent(&user)
            .await?
            .iter()
            .filter_map(|v| serde_json::from_str(v).ok())
            .collect()
    };
    let now = savi_core::event::now_ms();
    let last_batch = s.store.review_worker_seen().await?;
    Ok(Json(json!({
        "aiDecisions": events,
        "backgroundEnabled": settings
            .get("saviBackgroundReview")
            .is_some_and(|r| r.value == true),
        "dailyLimit": settings
            .get("saviDailyAdmissions")
            .and_then(|r| r.value.as_u64())
            .unwrap_or(3)
            .min(20),
        "vocabularyOwned": vocabulary_owned,
        "contentProgress": s.store.review_progress(&user).await?,
        "workerHealth": crate::review_pipeline::worker_status(last_batch, now),
        "workerReady": crate::review_pipeline::worker_ready(last_batch, now)
    })))
}
