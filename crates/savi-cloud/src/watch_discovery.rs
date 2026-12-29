//! Ranked episode discoveries. All selection evidence is account-scoped; the
//! model proposes, while source validation and serialized quotas decide saves.
use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    watch_review::{ReviewScope, WatchAction, WatchItem},
    watch_selection::{Evidence, KnowledgeSnapshot, Pick},
    AppState,
};
use axum::{extract::State, Json};
use savi_core::{
    event::now_ms,
    review::{self, Direction},
    subtitle::parse_subtitles,
    vocab::Bucket,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, sync::Arc};

mod candidates;
mod model;
mod settings;
use settings::is_enabled;
pub use settings::status;

const VERSION: &str = "episode-discovery-v2";
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub lang: String,
    pub episode_id: String,
    #[serde(default)]
    pub show: String,
    #[serde(default)]
    pub episode_title: String,
    pub subtitles: String,
    /// Only subtitle source positions actually captured/watched are eligible.
    pub watched_starts_ms: Vec<i64>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    lemma: String,
    surface: String,
    line_indices: Vec<usize>,
    episode_count: usize,
    evidence: Evidence,
    frequency: Value,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Proposal {
    line_index: usize,
    #[serde(flatten)]
    pick: Pick,
}
#[derive(Deserialize)]
struct Reply {
    picks: Vec<Proposal>,
    summary: String,
}
fn norm(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect()
}
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
pub async fn discover(
    State(s): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(b): Json<Request>,
) -> ApiResult<Json<Value>> {
    // Keep the accepted job alive across client timeouts. Admission is still
    // revalidated against current settings and account state before each save.
    tokio::spawn(async move { run(s, user, b).await })
        .await
        .map_err(|_| ApiError::internal("Episode analysis worker failed"))?
}
async fn run(
    s: Arc<AppState>,
    user: String,
    b: Request,
) -> ApiResult<Json<Value>> {
    if b.lang != "ja"
        || b.episode_id.trim().is_empty()
        || b.episode_id.len() > 256
        || b.show.len() > 512
        || b.episode_title.len() > 512
        || b.subtitles.len() > 500_000
        || b.watched_starts_ms.len() > 5000
    {
        return Err(ApiError::bad_request(
            "Invalid or oversized Japanese episode transcript",
        ));
    }
    if !is_enabled(&s.store.settings(&user).await?) {
        return Err(ApiError::bad_request(
            "Legacy episode discoveries require opt-in and are unavailable \
                 with Savi-owned vocabulary",
        ));
    }
    let lines = parse_subtitles(&b.subtitles).map_err(|_| {
        ApiError::bad_request("Unable to parse full episode subtitles")
    })?;
    if lines.is_empty() || lines.len() > 5000 || b.watched_starts_ms.is_empty()
    {
        return Err(ApiError::bad_request(
            "Full subtitles and watched source positions are required",
        ));
    }
    let full_text = lines
        .iter()
        .map(|l| l.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if full_text.len() > 160_000 {
        return Err(ApiError::bad_request(
            "Episode is too large for a complete analysis; no partial scan was \
                 made",
        ));
    }
    let mut coverage = b.watched_starts_ms.clone();
    coverage.sort_unstable();
    coverage.dedup();
    let day = now_ms().div_euclid(86400000);
    let key = format!(
        "discovery:{}:{}:{}",
        b.lang,
        day,
        hash(&format!(
            "{VERSION}:{}:{}:{coverage:?}",
            b.episode_id, b.subtitles
        ))
    );
    let lock = s.target_locks.builder_lock(&format!("discovery:{user}"));
    let _guard = lock.lock().await;
    if let Some(raw) = s.store.watch_context_get(&user, &key).await? {
        let cached: Value = serde_json::from_str(&raw)
            .map_err(|_| ApiError::internal("Discovery report unreadable"))?;
        return Ok(Json(cached));
    }
    let start = day * 86400000;
    let discoveries = s
        .store
        .watch_review_scoped(&user, ReviewScope::Discoveries)
        .await?;
    let used = discoveries
        .iter()
        .filter(|i| {
            i.kind == "discovery"
                && i.admitted_at_ms
                    .is_some_and(|t| t >= start && t < start + 86400000)
        })
        .count();
    let remaining = 10usize.saturating_sub(used);
    if remaining == 0 {
        return Ok(Json(
            json!({"status":"limit","added":0,"summary":"Today's 10 extra \
                 discoveries are already saved."}),
        ));
    }
    let analyzer = s.analyzers.get(&b.lang).ok_or_else(|| {
        ApiError::bad_request("No analyzer for this language")
    })?;
    let projections = crate::routes::projections(&s, &user, &b.lang).await?;
    let mature =
        review::known_lemmas(&projections.deck, Direction::Comprehension);
    let snapshot_raw = s
        .store
        .watch_context_get(&user, &format!("anki:{}", b.lang))
        .await?;
    let snapshot = snapshot_raw
        .as_deref()
        .map(|raw| serde_json::from_str::<KnowledgeSnapshot>(&raw))
        .transpose()
        .map_err(|_| {
            ApiError::internal(
                "Refresh unreadable Anki evidence before discovery",
            )
        })?;
    if snapshot
        .as_ref()
        .is_some_and(|v| now_ms() - v.observed_at_ms > 30 * 86400000)
    {
        return Err(ApiError::bad_request(
            "Refresh Anki evidence before discovering new words",
        ));
    }
    let entries = snapshot
        .as_ref()
        .map(|v| v.entries.as_slice())
        .unwrap_or(&[]);
    let baseline =
        crate::watch_selection::knowledge_baseline(&s, &user).await?;
    let saved = s
        .store
        .watch_review_scoped(&user, ReviewScope::Language(&b.lang))
        .await?;
    let mut excluded: HashSet<String> = saved
        .iter()
        .filter(|i| i.lang == b.lang)
        .map(|i| norm(&i.focus))
        .collect();
    // Include analyzer aliases for saved inflected single-word focuses.
    for i in saved.iter().filter(|i| i.lang == b.lang) {
        let ts = analyzer.reportable_lemmas(&i.focus);
        if ts.len() == 1 {
            excluded.insert(norm(&ts[0].lemma));
        }
    }
    let mut hovered: HashSet<_> = saved
        .iter()
        .filter(|i| i.kind == "hover" && i.episode_id == b.episode_id)
        .filter(|i| i.text_timing == "timed")
        .map(|i| i.line_start_ms)
        .collect();
    let untimed_hovers: HashSet<_> = saved
        .iter()
        .filter(|i| i.kind == "hover" && i.episode_id == b.episode_id)
        .filter(|i| i.text_timing == "untimed")
        .map(|i| norm(&i.line_text))
        .collect();

    // The legacy decision key identifies the episode and cue, including
    // skipped and deferred assessments that did not save a Review item.
    let cues: Vec<_> = lines
        .iter()
        .filter(|line| coverage.binary_search(&line.start_ms).is_ok())
        .map(|line| {
            let keys = crate::watch_review::capture_decision_keys(
                &b.lang,
                &b.episode_id,
                line.start_ms,
                &line.text,
            );
            (line.start_ms, keys)
        })
        .collect();
    let keys: Vec<_> = cues
        .iter()
        .flat_map(|(_, keys)| keys.iter().cloned())
        .collect();
    let assessed = s.store.watch_context_existing_keys(&user, &keys).await?;
    hovered.extend(
        cues.into_iter()
            .filter(|(_, keys)| keys.iter().any(|key| assessed.contains(key)))
            .map(|(at, _)| at),
    );
    let candidates::Scan {
        token_lines,
        candidates,
        evidence,
    } = candidates::scan(candidates::ScanInput {
        analyzer: analyzer.as_ref(),
        lines: &lines,
        projections: &projections,
        entries,
        mature: &mature,
        baseline: &baseline,
        day,
        excluded: &excluded,
        coverage: &coverage,
        hovered: &hovered,
        untimed_hovers: &untimed_hovers,
    });
    // Relevant whole-sentence/phrase cards must accompany word-level statuses.
    let normalized_full_text = norm(&full_text);
    let relevant: Vec<_> = entries
        .iter()
        .filter(|e| {
            let n = norm(&e.text);
            !n.is_empty()
                && (normalized_full_text.contains(&n)
                    || evidence.iter().any(|w| n.contains(&norm(&w.lemma))))
        })
        .collect();
    if relevant.len() > 3000 || evidence.len() > 5000 {
        return Err(ApiError::bad_request(
            "Episode evidence is too large; discovery was not truncated",
        ));
    }
    if candidates.is_empty() {
        let r = json!({"status":"complete","added":0,"summary":"No eligible \
             gaps beyond your saved and hovered words were found.","picks":[]});
        s.store
            .watch_context_put(&user, &key, &r.to_string())
            .await?;
        return Ok(Json(r));
    }
    let payload = model::payload(model::Prompt {
        lines: &lines,
        saved: &saved,
        b: &b,
        baseline: &baseline,
        evidence: &evidence,
        relevant: &relevant,
        candidates: &candidates,
        remaining,
    });
    let (reply, model) = model::propose(&s, &user, payload).await?;
    if s.store
        .watch_context_get(&user, &format!("anki:{}", b.lang))
        .await?
        != snapshot_raw
    {
        return Err(ApiError::bad_request(
            "Anki evidence changed during analysis. Retry with the refreshed \
                 history.",
        ));
    }
    let mut added = vec![];
    let mut rejected = 0;
    let mut picked = HashSet::new();
    for proposal in reply.picks {
        let Some(line) = lines.get(proposal.line_index) else {
            rejected += 1;
            continue;
        };
        let line_evidence: Vec<_> = evidence
            .iter()
            .filter(|e| {
                token_lines[proposal.line_index]
                    .iter()
                    .any(|t| t.lemma == e.lemma)
            })
            .cloned()
            .collect();
        let p = proposal.pick;
        let eligible = valid_candidate(&p, proposal.line_index, &candidates);
        let quoted = analyzer.reportable_lemmas(&p.quote);
        let focus_tokens = analyzer.reportable_lemmas(&p.focus);
        let focus_grounded = if p.category == "new_word" {
            focus_tokens.len() == 1
                && p.target_lemmas.contains(&focus_tokens[0].lemma)
        } else {
            norm(&p.quote).contains(&norm(&p.focus))
        };
        let grounded = focus_grounded
            && p.target_lemmas
                .iter()
                .all(|l| quoted.iter().any(|t| &t.lemma == l));
        if !eligible
            || !grounded
            || !line.text.contains(&p.quote)
            || excluded.contains(&norm(&p.focus))
            || !picked.insert(norm(&p.focus))
        {
            rejected += 1;
            continue;
        }
        let Ok(p) = crate::watch_selection::validate_decision(
            p,
            &line.text,
            &line_evidence,
        ) else {
            rejected += 1;
            continue;
        };
        let latest = s
            .store
            .watch_review_scoped(&user, ReviewScope::Language(&b.lang))
            .await?;
        if latest.iter().any(|i| {
            i.lang == b.lang
                && (norm(&i.focus) == norm(&p.focus)
                    || p.target_lemmas
                        .iter()
                        .any(|l| norm(&i.focus) == norm(l)))
        }) {
            continue;
        }
        // Recheck explicit known-word events added while AI was running.
        let current = crate::routes::projections(&s, &user, &b.lang).await?;
        if p.target_lemmas.iter().any(|l| {
            current.aggs.get(l).and_then(|a| a.bucket()) == Some(Bucket::Known)
        }) {
            continue;
        }
        if !is_enabled(&s.store.settings(&user).await?) {
            break;
        }
        let id = format!(
            "discovery:{}",
            hash(&format!(
                "{}:{}:{}:{}",
                b.lang,
                b.episode_id,
                line.start_ms,
                norm(&p.focus)
            ))
        );
        let frequency: Vec<_> = candidates
            .iter()
            .filter(|c| p.target_lemmas.contains(&c.lemma))
            .map(|c| {
                json!({
                    "lemma": c.lemma,
                    "episodeCount": c.episode_count,
                    "priorExposureDays": c.evidence.prior_exposure_days,
                    "dictionary": c.frequency,
                })
            })
            .collect();
        let reason = format!(
            "AI discovery #{}: {} Frequency evidence: {}",
            added.len() + 1,
            p.reason,
            frequency
                .iter()
                .filter_map(|v| Some(format!(
                    "{} occurs {} times in this episode",
                    v["lemma"].as_str()?,
                    v["episodeCount"]
                )))
                .collect::<Vec<_>>()
                .join("; ")
        );
        let item = WatchItem {
            bookmarked: None,
            text_timing: "timed".into(),
            learning_point: None,
            id: id.clone(),
            lang: b.lang.clone(),
            episode_id: b.episode_id.clone(),
            show: b.show.clone(),
            episode_title: b.episode_title.clone(),
            line_start_ms: line.start_ms,
            line_end_ms: line.end_ms,
            line_text: line.text.clone(),
            focus: p.focus.clone(),
            meaning: p.meaning.clone(),
            reason,
            kind: "discovery".into(),
            created_at_ms: now_ms(),
            due_at_ms: 8_000_000_000_000_000,
            dismissed: false,
            state: "candidate".into(),
            context: lines[proposal.line_index.saturating_sub(2)
                ..(proposal.line_index + 3).min(lines.len())]
                .iter()
                .filter(|l| l.index != proposal.line_index)
                .map(|l| l.text.clone())
                .collect(),
            learning_kind: "vocabulary".into(),
            schedule: None,
            admitted_at_ms: None,
            feedback: None,
        };
        s.store.watch_review_save(&user, item).await?;
        let action = WatchAction {
            id: uuid::Uuid::new_v4(),
            item_id: id.clone(),
            action: "admit".into(),
            at_ms: now_ms(),
        };
        match s.store.watch_review_action(&user, action, 20).await {
            Ok(Some(item)) if item.state == "scheduled" => added.push(json!({
                "id":id,
                "focus":p.focus,
                "reason":p.reason,
                "frequency":frequency,
                "rank":added.len()+1
            })),
            _ => break,
        }
    }
    let report = json!({"status":"complete",
        "added":added.len(),
        "summary":reply.summary,
        "picks":added,
        "rejected":rejected,
        "model":model,
        "checkedAtMs":now_ms(),
        "fullTranscriptLines":lines.len(),
        "eligibleWords":candidates.len(),
        "ankiObservedAtMs":snapshot.map(|s|s.observed_at_ms)});
    s.store
        .watch_context_put(&user, &key, &report.to_string())
        .await?;
    Ok(Json(report))
}
fn valid_candidate(p: &Pick, index: usize, candidates: &[Candidate]) -> bool {
    p.decision == "save"
        && matches!(p.category.as_str(), "new_word" | "new_expression")
        && p.confidence >= 0.8
        && !p.target_lemmas.is_empty()
        && p.target_lemmas.iter().all(|l| {
            candidates
                .iter()
                .any(|c| &c.lemma == l && c.line_indices.contains(&index))
        })
}
