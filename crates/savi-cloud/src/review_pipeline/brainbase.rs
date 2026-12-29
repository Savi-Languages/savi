//! Optional managed-agent transport. The durable receipt survives worker
//! restarts. A lost create response is NEVER blindly resubmitted (it may have
//! been billed).
use super::Job;
use crate::AppState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub thread_id: Option<String>,
    pub started_at_ms: i64,
}
#[derive(Clone)]
struct Config {
    key: String,
    agent: String,
}
impl Config {
    fn load() -> Result<Self, String> {
        let key = std::env::var("BRAINBASE_API_KEY")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .ok_or("brainbase_credentials_missing")?;
        let agent = std::env::var("SAVI_REVIEW_BRAINBASE_AGENT_ID")
            .map_err(|_| "brainbase_agent_missing")?;
        uuid::Uuid::parse_str(&agent).map_err(|_| "brainbase_agent_invalid")?;
        Ok(Self { key, agent })
    }
}
pub fn selected() -> bool {
    std::env::var("SAVI_REVIEW_PROVIDER").is_ok_and(|v| v == "brainbase")
}
fn request(
    config: &Config,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(20))
        .redirects(0)
        .build();
    let url = format!("https://api.brainbaselabs.com{path}");
    let r = if let Some(body) = body {
        agent
            .post(&url)
            .set("Authorization", &format!("Bearer {}", config.key))
            .send_json(body)
    } else {
        agent
            .get(&url)
            .set("Authorization", &format!("Bearer {}", config.key))
            .call()
    };
    let response = r.map_err(|e| {
        match e {
            ureq::Error::Status(401 | 403, _) => {
                "brainbase_credentials_rejected"
            }
            ureq::Error::Status(402, _) => "brainbase_billing_required",
            ureq::Error::Status(429, _) => "brainbase_rate_limited",
            _ => "brainbase_unavailable",
        }
        .to_string()
    })?;
    use std::io::Read;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(262145)
        .read_to_end(&mut bytes)
        .map_err(|_| "brainbase_unavailable")?;
    if bytes.len() > 262144 {
        return Err("brainbase_response_too_large".into());
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| "brainbase_invalid_response".into())
}
fn final_text(messages: &Value) -> Result<String, String> {
    let items = messages["items"]
        .as_array()
        .ok_or("brainbase_invalid_response")?;
    if items.iter().any(|m| {
        m["role"] == "tool"
            || match &m["tool_calls"] {
                Value::Null => false,
                Value::Array(v) => !v.is_empty(),
                Value::Object(v) => !v.is_empty(),
                _ => true,
            }
    }) {
        return Err("brainbase_unexpected_tools".into());
    }
    let answers: Vec<_> =
        items.iter().filter(|m| m["role"] == "assistant").collect();
    // A single raw JSON answer is the contract. Prose/tool chatter/multiple
    // assistant messages require inspection instead of heuristic extraction.
    if answers.len() != 1 {
        return Err("brainbase_ambiguous_output".into());
    }
    let text = answers[0]["content"]
        .as_str()
        .ok_or("brainbase_invalid_response")?;
    if text.len() > 65536 {
        return Err("brainbase_response_too_large".into());
    }
    // Candidate IDs become typed targets in parse_selection, after this
    // transport layer. Validate the wire envelope, not hydrated points.
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Selection {
        #[serde(rename = "defer")]
        _defer: bool,
        #[serde(rename = "targets")]
        _targets: Vec<Value>,
    }
    serde_json::from_str::<Selection>(text)
        .map_err(|_| "brainbase_invalid_analysis")?;
    Ok(text.into())
}
pub async fn step(
    s: Arc<AppState>,
    job: &Job,
    input: Value,
    prompt: &str,
) -> Result<String, String> {
    let config = Config::load()?;
    let now = savi_core::event::now_ms();
    // A disabled job must keep no phantom submission receipt.
    super::analysis::check_submission(&s, job).await?;
    let Some(run) = &job.provider_run else {
        // Persist intent BEFORE making a potentially billable, non-idempotent
        // call. The account budget is enforced atomically by the store.
        let run = Run {
            thread_id: None,
            started_at_ms: now,
        };
        if !s
            .store
            .review_provider_run(job, run.clone())
            .await
            .map_err(|_| "provider_receipt_unavailable")?
        {
            return Err("provider_budget_or_stale_lease".into());
        }
        let body = json!({"agent_id":config.agent,
        "title":"Savi vocabulary analysis",
        "input":format!("{prompt}\n{}",input),"metadata":{"savi_job":job.id}});
        let response = tokio::task::spawn_blocking(move || {
            request(&config, "/v2/threads", Some(body))
        })
        .await
        .map_err(|_| "brainbase_submission_unknown")?
        .map_err(|_| "brainbase_submission_unknown")?;
        let id = response["thread_id"]
            .as_str()
            .filter(|id| uuid::Uuid::parse_str(id).is_ok())
            .ok_or("brainbase_submission_unknown")?;
        if !s
            .store
            .review_provider_run(
                job,
                Run {
                    thread_id: Some(id.into()),
                    ..run
                },
            )
            .await
            .map_err(|_| "provider_receipt_unavailable")?
        {
            return Err("brainbase_submission_unknown".into());
        }
        return Err("provider_pending".into());
    };
    let Some(id) = run.thread_id.clone() else {
        return Err("brainbase_submission_unknown".into());
    };
    if now - run.started_at_ms > 600_000 {
        return Err("brainbase_deadline_exceeded".into());
    }
    tokio::task::spawn_blocking(move || {
        let state = request(&config, &format!("/v2/threads/{id}"), None)?;
        match state["status"].as_str() {
            Some("running") => Err("provider_pending".into()),
            Some("success") => final_text(&request(
                &config,
                &format!("/v2/threads/{id}/messages?limit=100"),
                None,
            )?),
            Some("need_more_info" | "idle") => {
                Err("brainbase_needs_attention".into())
            }
            Some("fail") => Err("brainbase_run_failed".into()),
            _ => Err("brainbase_invalid_response".into()),
        }
    })
    .await
    .map_err(|_| "brainbase_unavailable")?
}
pub fn permanent(error: &str) -> bool {
    if error == "provider_configuration"
        || error.starts_with("provider_attention:")
    {
        return true;
    }
    matches!(
        error,
        "brainbase_submission_unknown"
            | "brainbase_deadline_exceeded"
            | "brainbase_needs_attention"
            | "brainbase_run_failed"
            | "brainbase_credentials_missing"
            | "brainbase_credentials_rejected"
            | "brainbase_billing_required"
            | "brainbase_agent_missing"
            | "brainbase_agent_invalid"
            | "brainbase_unexpected_tools"
            | "brainbase_ambiguous_output"
            | "brainbase_invalid_analysis"
            | "brainbase_invalid_response"
            | "brainbase_response_too_large"
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn candidate_ids_are_resolved_before_target_validation() {
        let answer = json!({"defer":false,"targets":[{
            "candidateId":0,"reason":"In context","coveredBy":null
        }]});
        let reply = final_text(&json!({"items":[
            {"role":"assistant","content":answer.to_string()}
        ]}))
        .unwrap();
        let registry = savi_core::analyzer::AnalyzerRegistry::new();
        let cs = super::super::candidates(&registry, "食べました");
        let got = super::super::parse_selection(&reply, &cs).unwrap();
        assert_eq!(got.targets[0].point.id, cs[0].point.id);
    }
    #[test]
    fn requires_a_single_raw_json_answer() {
        assert!(final_text(&json!({"items":[
            {"role":"user","content":"input"},
            {"role":"assistant","content":"{\"defer\":false,\"targets\":[]}"}
        ]}))
        .is_ok());
        for content in [
            "Here is your answer: {}",
            "```json\n{}\n```",
            "{\"targets\":[],\"unexpected\":true}",
        ] {
            assert!(final_text(
                &json!({"items":[{"role":"assistant","content":content}]})
            )
            .is_err());
        }
        assert!(final_text(&json!({"items":[
            {"role":"assistant","content":"{}"},
            {"role":"assistant","content":"{}"}
        ]}))
        .is_err());
    }
}
