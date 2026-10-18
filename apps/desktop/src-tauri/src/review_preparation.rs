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
fn persist_revisions(
    path: &std::path::Path,
    revisions: &HashMap<String, i64>,
) -> std::io::Result<()> {
    use std::io::Write;
    let temporary = path.with_extension("tmp");
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = std::fs::File::create(&temporary)?;
    file.write_all(&serde_json::to_vec(revisions)?)?;
    file.sync_all()?;
    std::fs::rename(temporary, path)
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
        // Revision cursors contain account/source metadata only, never tokens or
        // transcript text. Persist before considering the source fully synced.
        let mut revisions: HashMap<String, i64> = std::fs::read(&cursor_file)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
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
                let _ = app.emit(
                    "savi://review-preparation",
                    json!({"status":"waiting_to_sync"}),
                );
                continue;
            };
            if !upload_allowed(&settings) {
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
                let _ = app.emit(
                    "savi://review-preparation",
                    json!({"status":"waiting_to_sync"}),
                );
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
            let episode_id = episode["captureId"].as_str().unwrap_or(id);
            let source_id = format!("captured:{episode_id}");
            let revision_key =
                serde_json::to_string(&(&session.cloud_base, &account, &source_id)).unwrap();
            let expected = revisions.get(&revision_key).copied().unwrap_or(0);
            let mut ids = Vec::<String>::new();
            for batch in lines.chunks(100) {
                // Consent can change while a long episode is being staged.
                let consent = get(&client, format!("{}/v2/settings", session.cloud_base), &session.access_token).await;
                if !state.matches(&session) || !consent.as_ref().is_ok_and(upload_allowed) {
                    ok = false;
                    break;
                }
                let response = client
                    .post(format!("{}/v2/watch-review/prepare", session.cloud_base))
                    .bearer_auth(&session.access_token)
                    .header("content-type", "application/json")
                    .body(json!({"lines":batch,"staged":true}).to_string())
                    .send()
                    .await;
                let receipt = match response {
                    Ok(r) if r.status().is_success() => r.text().await.ok().and_then(|raw| serde_json::from_str::<Value>(&raw).ok()),
                    _ => None,
                };
                let acknowledged = receipt
                    .as_ref()
                    .filter(|r| r["contentVersioning"] == 1 && r["status"] == "staged")
                    .and_then(|r| r["analysisIds"].as_array())
                    .filter(|v| v.len() == batch.len() && v.iter().all(|id| id.as_str().is_some()));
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
                let response = client.put(format!("{}/v2/watch-review/content",session.cloud_base))
                    .bearer_auth(&session.access_token).header("content-type","application/json")
                    .body(json!({"sourceId":source_id,"episodeId":episode_id,"expectedRevision":expected,"analysisIds":ids}).to_string())
                    .send().await;
                let receipt = match response {
                    Ok(r) if r.status().is_success() => r.text().await.ok().and_then(|raw| serde_json::from_str::<Value>(&raw).ok()),
                    _ => None,
                };
                if let Some(revision) = receipt
                    .as_ref()
                    .filter(|r| r["sourceId"] == source_id && r["analysisIds"] == json!(ids))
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
    fn local_transcripts_require_explicit_sync_consent() {
        for consent in [Value::Null, json!({"enabled":false}), json!(true)] {
            assert!(!upload_allowed(&json!({"settings":{
                "saviBackgroundReview":{"value":true}, "transcriptSync":{"value":consent}
            }})));
        }
        assert!(upload_allowed(&json!({"settings":{
            "saviBackgroundReview":{"value":true}, "transcriptSync":{"value":{"enabled":true}}
        }})));
        assert!(!upload_allowed(&json!({"settings":{"transcriptSync":{"value":{"enabled":true}}}})));
    }

    #[test]
    fn source_conflict_receipts_survive_restart_and_only_changed_content_retries() {
        let directory=tempfile::tempdir().unwrap();let path=directory.path().join("conflicts.json");
        let summary=json!({"id":"one","sidecarRevision":1});
        let receipts=HashMap::from([("a".to_owned(),fingerprint(&summary))]);
        persist_revisions(&path,&receipts).unwrap();
        let restored=serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert!(receipt_matches(&restored,"a",&summary));
        assert!(!receipt_matches(&restored,"a",&json!({"id":"one","sidecarRevision":2})));
        assert!(!receipt_matches(&restored,"other-account",&summary));
        assert_eq!(fingerprint(&json!("hello")),"5aa762ae383fbb727af3c7a36d4940a5b8c40a989452d2304fc958ff3f354e7a");
    }
    #[test]
    fn retries_back_off_and_conflicts_never_resurrect_or_replace_divergent_sources(){
        assert_eq!(retry_delay(1),30);assert_eq!(retry_delay(20),3600);
        let ids=vec!["a".into(),"b".into()];
        assert!(compatible_manifest(&json!({"revision":2,"analysisIds":["a"]}),&ids));
        assert!(!compatible_manifest(&json!({"revision":2,"analysisIds":["c"]}),&ids));
        assert!(!compatible_manifest(&json!({"revision":2,"analysisIds":[],"deleted":true}),&ids));
    }
    #[test]
    fn revision_cursors_survive_restart_and_replacement_without_losing_another_account() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("revisions.json");
        let mut cursors = HashMap::from([
            ("account-a:source".into(), 1),
            ("account-b:source".into(), 3),
        ]);
        persist_revisions(&path, &cursors).unwrap();
        cursors.insert("account-a:source".into(), 2);
        persist_revisions(&path, &cursors).unwrap();
        let restored: HashMap<String, i64> =
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(restored["account-a:source"], 2);
        assert_eq!(restored["account-b:source"], 3);
    }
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
