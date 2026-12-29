//! Native reconciliation of durable library sidecars into cloud preparation.
//! Runs without a Review window. Files remain the retry source until every
//! batch is accepted; an interrupted upload is replayed with deterministic cue
//! IDs.

mod cues;
mod receipts;

use cues::{compatible_manifest, cue_batch};
use receipts::{
    account_namespace, fingerprint, persist_revisions, receipt_matches,
    retry_delay,
};

use crate::cloud_sync::SyncState;

use base64::Engine;

use serde_json::{json, Value};

use sha2::{Digest, Sha256};

use std::{collections::HashMap, sync::Arc, time::Duration};

use tauri::{AppHandle, Emitter};

use tauri_plugin_http::reqwest;

async fn get(
    client: &reqwest::Client,
    url: String,
    token: &str,
) -> Result<Value, ()> {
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

fn upload_allowed(settings: &Value) -> bool {
    settings["settings"]["saviBackgroundReview"]["value"] == true
        && settings["settings"]["transcriptSync"]["value"]["enabled"] == true
}

pub fn spawn(
    app: AppHandle,
    daemon: String,
    token: String,
    state: Arc<SyncState>,
    cursor_file: std::path::PathBuf,
) {
    // Tauri setup runs outside Tokio; use the host runtime just like cloud
    // sync.
    tauri::async_runtime::spawn(async move {
        // Independent timeout and task: review preparation cannot stall event
        // sync.
        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
        else {
            return;
        };
        let receipts_file = cursor_file.with_extension("receipts.json");
        let mut accepted: HashMap<String, (String, String)> =
            std::fs::read(&receipts_file)
                .ok()
                .and_then(|raw| serde_json::from_slice(&raw).ok())
                .unwrap_or_default();
        let conflicts_file = cursor_file.with_extension("conflicts.json");
        let mut conflicts: HashMap<String, String> =
            std::fs::read(&conflicts_file)
                .ok()
                .and_then(|raw| serde_json::from_slice(&raw).ok())
                .unwrap_or_default();
        let mut failures: HashMap<String, (u32, std::time::Instant)> =
            HashMap::new();
        // Revision cursors contain account/source metadata only, never tokens
        // or transcript text. Persist before considering the source fully
        // synced.
        let mut revisions: HashMap<String, i64> = std::fs::read(&cursor_file)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        let mut cursor = 0usize;
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let Some(session) = state.snapshot() else {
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
                let _ = app.emit(
                    "savi://review-preparation",
                    json!({"status":"waiting_to_sync"}),
                );
                continue;
            };
            if !upload_allowed(&settings) {
                let _ = app.emit(
                    "savi://review-preparation",
                    json!({"status":"disabled"}),
                );
                continue;
            }
            let Ok(library) =
                get(&client, format!("{daemon}/v2/episodes"), &token).await
            else {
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
            let namespace =
                serde_json::to_string(&(&session.cloud_base, &account))
                    .unwrap();
            // Examine summaries cheaply, prioritizing transcripts not yet
            // accepted. Sidecar mtime/line count changes invalidate a
            // previously synced file.
            let eligible: Vec<_> = episodes
                .iter()
                .filter(|e| e["lang"] == "ja" && e["id"].as_str().is_some())
                .filter(|e| {
                    let key = serde_json::to_string(&(
                        &namespace,
                        e["id"].as_str().unwrap(),
                    ))
                    .unwrap();
                    !receipt_matches(&conflicts, &key, e)
                        && accepted.get(&key).map(|(summary, _)| summary)
                            != Some(&fingerprint(e))
                        && failures.get(&key).is_none_or(|(_, until)| {
                            std::time::Instant::now() >= *until
                        })
                })
                .collect();
            if episodes.iter().any(|e| {
                e["id"].as_str().is_some_and(|id| {
                    receipt_matches(
                        &conflicts,
                        &serde_json::to_string(&(&namespace, id)).unwrap(),
                        e,
                    )
                })
            }) {
                let _ = app.emit(
                    "savi://review-preparation",
                    json!({"status":"source_conflict",
                "reasonCode":"source_conflict"}),
                );
            }
            if eligible.is_empty() {
                continue;
            }
            // Round-robin prevents one inaccessible sidecar from starving later
            // content.
            let episode = eligible[cursor % eligible.len()];
            cursor = cursor.wrapping_add(1);
            if episode["lang"] != "ja" {
                continue;
            }
            let Some(id) = episode["id"].as_str() else {
                continue;
            };
            let key = serde_json::to_string(&(&namespace, id)).unwrap();
            let attempts = failures
                .get(&key)
                .map(|(n, _)| *n)
                .unwrap_or(0)
                .saturating_add(1);
            failures.insert(
                key.clone(),
                (
                    attempts,
                    std::time::Instant::now()
                        + Duration::from_secs(retry_delay(attempts)),
                ),
            );
            let Ok(mut url) =
                reqwest::Url::parse(&format!("{daemon}/v2/episodes/"))
            else {
                continue;
            };
            if let Ok(mut segments) = url.path_segments_mut() {
                segments.pop_if_empty().push(id);
            }
            let Ok(sidecar) = get(&client, url.to_string(), &token).await
            else {
                let _ = app.emit(
                    "savi://review-preparation",
                    json!({"status":"waiting_to_sync"}),
                );
                continue;
            };
            let lines = cue_batch(episode, &sidecar);
            if lines.is_empty()
                || lines.len()
                    != sidecar["lines"].as_array().map_or(0, Vec::len)
            {
                let _ = app.emit(
                    "savi://review-preparation",
                    json!({"status":"waiting_to_sync",
                "reasonCode":"source_needs_timing"}),
                );
                continue;
            }
            let signature = fingerprint(&json!(lines));
            if accepted.get(&key).map(|(_, content)| content)
                == Some(&signature)
            {
                accepted.insert(key.clone(), (fingerprint(episode), signature));
                if persist_revisions(&receipts_file, &accepted).is_err() {
                    accepted.remove(&key);
                }
                failures.remove(&key);
                continue;
            }
            let mut ok = true;
            let episode_id = episode["captureId"].as_str().unwrap_or(id);
            let source_id = format!("captured:{episode_id}");
            let revision_key = serde_json::to_string(&(
                &session.cloud_base,
                &account,
                &source_id,
            ))
            .unwrap();
            let expected = revisions.get(&revision_key).copied().unwrap_or(0);
            let mut ids = Vec::<String>::new();
            for batch in lines.chunks(100) {
                // Consent can change while a long episode is being staged.
                let consent = get(
                    &client,
                    format!("{}/v2/settings", session.cloud_base),
                    &session.access_token,
                )
                .await;
                if !state.matches(&session)
                    || !consent.as_ref().is_ok_and(upload_allowed)
                {
                    ok = false;
                    break;
                }
                let response = client
                    .post(format!(
                        "{}/v2/watch-review/prepare",
                        session.cloud_base
                    ))
                    .bearer_auth(&session.access_token)
                    .header("content-type", "application/json")
                    .body(json!({"lines":batch,"staged":true}).to_string())
                    .send()
                    .await;
                let receipt = match response {
                    Ok(r) if r.status().is_success() => {
                        r.text().await.ok().and_then(|raw| {
                            serde_json::from_str::<Value>(&raw).ok()
                        })
                    }
                    _ => None,
                };
                let acknowledged = receipt
                    .as_ref()
                    .filter(|r| {
                        r["contentVersioning"] == 1 && r["status"] == "staged"
                    })
                    .and_then(|r| r["analysisIds"].as_array())
                    .filter(|v| {
                        v.len() == batch.len()
                            && v.iter().all(|id| id.as_str().is_some())
                    });
                let Some(acknowledged) = acknowledged else {
                    ok = false;
                    break;
                };
                ids.extend(
                    acknowledged
                        .iter()
                        .map(|id| id.as_str().unwrap().to_owned()),
                );
            }
            ids.sort();
            ids.dedup();
            if ok && state.matches(&session) {
                let mut response = client
                    .put(format!(
                        "{}/v2/watch-review/content",
                        session.cloud_base
                    ))
                    .bearer_auth(&session.access_token)
                    .header("content-type", "application/json")
                    .body(
                        json!({
                            "sourceId":source_id,
                            "episodeId":episode_id,
                            "expectedRevision":expected,
                            "analysisIds":ids
                        })
                        .to_string(),
                    )
                    .send()
                    .await;
                // A shorter manifest could be an intentional trim.
                if response.as_ref().is_ok_and(|r| r.status().as_u16() == 409) {
                    let mut url = reqwest::Url::parse(&format!(
                        "{}/v2/watch-review/content",
                        session.cloud_base
                    ))
                    .unwrap();
                    url.query_pairs_mut().append_pair("sourceId", &source_id);
                    if let Ok(current) =
                        get(&client, url.to_string(), &session.access_token)
                            .await
                    {
                        if compatible_manifest(&current, &ids)
                            && state.matches(&session)
                        {
                            response = client
                                .put(format!(
                                    "{}/v2/watch-review/content",
                                    session.cloud_base
                                ))
                                .bearer_auth(&session.access_token)
                                .header("content-type", "application/json")
                                .body(
                                    json!({"sourceId":source_id,
                                    "episodeId":episode_id,
                                    "expectedRevision":current["revision"],
                                    "analysisIds":ids})
                                    .to_string(),
                                )
                                .send()
                                .await;
                        }
                    }
                }
                if response.as_ref().is_ok_and(|r| r.status().as_u16() == 409) {
                    conflicts.insert(key.clone(), fingerprint(episode));
                    let _ = persist_revisions(&conflicts_file, &conflicts);
                    let _ = app.emit(
                        "savi://review-preparation",
                        json!({"status":"source_conflict",
                    "reasonCode":"source_conflict"}),
                    );
                    continue;
                }
                let receipt = match response {
                    Ok(r) if r.status().is_success() => {
                        r.text().await.ok().and_then(|raw| {
                            serde_json::from_str::<Value>(&raw).ok()
                        })
                    }
                    _ => None,
                };
                if let Some(revision) = receipt
                    .as_ref()
                    .filter(|r| {
                        r["sourceId"] == source_id
                            && r["analysisIds"] == json!(ids)
                    })
                    .and_then(|r| r["revision"].as_i64())
                    .filter(|v| *v > 0)
                {
                    revisions.insert(revision_key, revision);
                    ok = persist_revisions(&cursor_file, &revisions).is_ok()
                        && state.matches(&session);
                } else {
                    ok = false;
                }
            } else {
                ok = false;
            }
            if ok {
                conflicts.remove(&key);
                let _ = persist_revisions(&conflicts_file, &conflicts);
                accepted.insert(key.clone(), (fingerprint(episode), signature));
                ok = persist_revisions(&receipts_file, &accepted).is_ok();
                if ok {
                    failures.remove(&key);
                } else {
                    accepted.remove(&key);
                }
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
mod tests;
