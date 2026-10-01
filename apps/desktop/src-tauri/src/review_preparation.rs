//! Native reconciliation of durable library sidecars into cloud preparation.
//! Runs without a Review window. Files remain the retry source until every
//! batch is accepted; an interrupted upload is replayed with deterministic cue IDs.
use crate::cloud_sync::SyncState;
use base64::Engine;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Emitter};
use tauri_plugin_http::reqwest;

fn cue_batch(episode: &Value, sidecar: &Value) -> Vec<Value> {
    if episode["lang"] != "ja" || sidecar["lang"] != "ja" {
        return vec![];
    }
    let Some(lines) = sidecar["lines"].as_array() else {
        return vec![];
    };
    lines.iter().enumerate().filter_map(|(i,line)| {
        let start = line["sourceStartMs"].as_i64()?;
        let duration = line["endMs"].as_i64()? - line["startMs"].as_i64()?;
        let text = line["text"].as_str()?;
        if start < 0 || duration <= 0 || duration > 120000 || text.trim().is_empty() || text.len() > 4000 { return None; }
        Some(json!({"lang":"ja","episodeId":episode["captureId"].as_str().or(episode["id"].as_str())?,
            "show":episode["show"].as_str().unwrap_or(""),"episodeTitle":episode["title"].as_str().unwrap_or(""),
            "lineStartMs":start,"lineEndMs":start+duration,"lineText":text,
            "context":lines[i.saturating_sub(2)..i].iter().filter_map(|l|l["text"].as_str()).filter(|s|s.len()<=4000).collect::<Vec<_>>(),
            "kind":"hover","focus":"","meaning":"","reason":"","dwellMs":0}))
    }).collect()
}
fn fingerprint(value: &Value) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    value.to_string().hash(&mut h);
    h.finish()
}
async fn get(client: &reqwest::Client, url: String, token: &str) -> Result<Value, ()> {
    let body = client
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| ())?
        .error_for_status()
        .map_err(|_| ())?
        .text()
        .await
        .map_err(|_| ())?;
    serde_json::from_str(&body).map_err(|_| ())
}

// This is a cache namespace only. Every cloud request is still authenticated by
// the server. Rotating an access token must not re-upload the entire library.
fn account_namespace(token: &str) -> Option<String> {
    let body = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(token.split('.').nth(1)?)
        .ok()?;
    let claims: Value = serde_json::from_slice(&body).ok()?;
    Some(format!(
        "{}:{}",
        claims["iss"].as_str()?,
        claims["sub"].as_str()?
    ))
}
pub fn spawn(app: AppHandle, daemon: String, token: String, state: Arc<SyncState>) {
    // Tauri setup runs outside Tokio; use the host runtime just like cloud sync.
    tauri::async_runtime::spawn(async move {
        // Independent timeout and task: review preparation cannot stall event sync.
        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
        else {
            return;
        };
        let mut accepted: HashMap<(String, String), (u64, u64)> = HashMap::new();
        let mut cursor = 0usize;
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let Some(session) = state.snapshot() else {
                accepted.clear();
                continue;
            };
            if session.is_stale(crate::cloud_sync::now_epoch_s()) {
                continue;
            }
            let Ok(settings) = get(
                &client,
                format!("{}/v2/settings", session.cloud_base),
                &session.access_token,
            )
            .await
            else {
                let _ = app.emit("savi://review-preparation", json!({"status":"waiting_to_sync"}));
                continue;
            };
            if settings["settings"]["saviBackgroundReview"]["value"] != true {
                accepted.clear();
                let _ = app.emit("savi://review-preparation", json!({"status":"disabled"}));
                continue;
            }
            let Ok(library) = get(&client, format!("{daemon}/v2/episodes"), &token).await else {
                continue;
            };
            let Some(episodes) = library["episodes"].as_array() else {
                continue;
            };
            if episodes.is_empty() {
                continue;
            }
            let Some(account) = account_namespace(&session.access_token) else {
                continue;
            };
            accepted.retain(|(owner, _), _| owner == &account);
            // Examine summaries cheaply, prioritizing transcripts not yet accepted.
            // Sidecar mtime/line count changes invalidate a previously synced file.
            let eligible: Vec<_> = episodes
                .iter()
                .filter(|e| e["lang"] == "ja" && e["id"].as_str().is_some())
                .filter(|e| {
                    let key = (account.clone(), e["id"].as_str().unwrap().to_owned());
                    accepted.get(&key).map(|(summary, _)| *summary) != Some(fingerprint(e))
                })
                .collect();
            if eligible.is_empty() {
                continue;
            }
            // Round-robin prevents one inaccessible sidecar from starving later content.
            let episode = eligible[cursor % eligible.len()];
            cursor = cursor.wrapping_add(1);
            if episode["lang"] != "ja" {
                continue;
            }
            let Some(id) = episode["id"].as_str() else {
                continue;
            };
            let Ok(mut url) = reqwest::Url::parse(&format!("{daemon}/v2/episodes/")) else {
                continue;
            };
            if let Ok(mut segments) = url.path_segments_mut() {
                segments.pop_if_empty().push(id);
            }
            let Ok(sidecar) = get(&client, url.to_string(), &token).await else {
                let _ = app.emit("savi://review-preparation", json!({"status":"waiting_to_sync"}));
                continue;
            };
            let lines = cue_batch(episode, &sidecar);
            let signature = fingerprint(&json!(lines));
            let key = (account.clone(), id.to_owned());
            if accepted.get(&key).map(|(_, content)| *content) == Some(signature) {
                accepted.insert(key, (fingerprint(episode), signature));
                continue;
            }
            let mut ok = true;
            for batch in lines.chunks(100) {
                if !state.matches(&session) {
                    ok = false;
                    break;
                }
                let response = client
                    .post(format!("{}/v2/watch-review/prepare", session.cloud_base))
                    .bearer_auth(&session.access_token)
                    .header("content-type", "application/json")
                    .body(json!({"lines":batch}).to_string())
                    .send()
                    .await;
                if !response.is_ok_and(|r| r.status().is_success()) {
                    ok = false;
                    break;
                }
            }
            if ok {
                accepted.insert(key, (fingerprint(episode), signature));
            }
            // No subtitle text, title, ID or token in diagnostics.
            let _ = app.emit(
                "savi://review-preparation",
                json!({"status":if ok{"synced"}else{"waiting_to_sync"}}),
            );
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn source_timeline_and_context_survive_preparation_without_interest() {
        let e = json!({"id":"show/one","captureId":"netflix_123","lang":"ja","title":"episode"});
        let s = json!({"lang":"ja","lines":[{"text":"前","sourceStartMs":1000,"startMs":0,"endMs":1000},{"text":"食べない","sourceStartMs":9000,"startMs":1000,"endMs":2500}]});
        let lines = cue_batch(&e, &s);
        assert_eq!(lines[1]["lineStartMs"], 9000);
        assert_eq!(lines[1]["lineEndMs"], 10500);
        assert_eq!(lines[1]["context"], json!(["前"]));
        assert_eq!(lines[1]["episodeId"], "netflix_123");
        assert_eq!(lines[1]["dwellMs"], 0);
    }
    #[test]
    fn absent_source_times_and_wrong_languages_are_not_guessed() {
        let e = json!({"id":"one","lang":"ja"});
        let s = json!({"lang":"ja","lines":[{"text":"文","startMs":0,"endMs":1000}]});
        assert!(cue_batch(&e, &s).is_empty());
        assert!(cue_batch(&json!({"id":"one","lang":"en"}), &s).is_empty());
    }
}
