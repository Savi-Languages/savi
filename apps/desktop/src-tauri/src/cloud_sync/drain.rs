use super::*;

/// Matches the webview loop's page size (and the daemon's own cap).
const OUTBOX_LIMIT: u32 = 500;

#[derive(Debug)]
pub(crate) enum DrainError {
    Changed,
    /// The cloud rejected the account token — refresh it, don't retry blindly.
    Unauthorized,
    /// Anything else (daemon/cloud unreachable, non-auth HTTP failure).
    Other(String),
}

impl std::fmt::Display for DrainError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DrainError::Changed => write!(f, "session changed"),
            DrainError::Unauthorized => {
                write!(f, "cloud rejected the account token")
            }
            DrainError::Other(msg) => write!(f, "{msg}"),
        }
    }
}

/// One batch off `GET /v2/outbox`: the verbatim body (pushed to the cloud
/// untouched) plus the per-stream ids needed for the ack.
struct OutboxBatch {
    body: serde_json::Value,
    encounter_ids: Vec<String>,
    action_ids: Vec<String>,
    session_ids: Vec<String>,
}

impl OutboxBatch {
    /// Counts ARRAY LENGTHS, not extracted ids, mirroring the webview loop it
    /// replaces — and it must count EVERY stream: a zero means "outbox empty"
    /// and skips the push, so an uncounted stream would silently never sync
    /// (engagement sessions were stranded exactly that way once).
    fn moved(&self) -> usize {
        stream_len(&self.body, "encounters")
            + stream_len(&self.body, "actions")
            + stream_len(&self.body, "sessions")
    }
}

fn stream_len(body: &serde_json::Value, key: &str) -> usize {
    body.get(key).and_then(|v| v.as_array()).map_or(0, Vec::len)
}

/// Ids of one stream; a daemon older than this shell omits arrays it doesn't
/// know about, and that must read as "empty", not wedge the whole drain.
fn stream_ids(body: &serde_json::Value, key: &str) -> Vec<String> {
    body.get(key)
        .and_then(|v| v.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    row.get("id").and_then(|id| id.as_str()).map(str::to_owned)
                })
                .collect()
        })
        .unwrap_or_default()
}

async fn fetch_outbox(
    client: &reqwest::Client,
    daemon_base: &str,
    daemon_token: &str,
    handle: &str,
) -> Result<OutboxBatch, DrainError> {
    let daemon = daemon_base.trim_end_matches('/');
    let res = client
        .get(format!("{daemon}/v2/outbox?limit={OUTBOX_LIMIT}"))
        .header("x-savi-outbox", handle)
        .bearer_auth(daemon_token)
        .send()
        .await
        .map_err(|e| DrainError::Other(format!("outbox drain failed: {e}")))?;
    if !res.status().is_success() {
        return Err(DrainError::Other(format!(
            "outbox drain failed: HTTP {}",
            res.status().as_u16()
        )));
    }
    // Older daemons ignore the capability and return a global outbox.
    if !res
        .headers()
        .get("x-savi-outbox")
        .is_some_and(|h| h == "scoped-v1")
    {
        return Err(DrainError::Other("unscoped outbox".into()));
    }
    // The plugin's re-exported reqwest ships without its `json` feature —
    // explicit bytes + serde_json instead of a second reqwest dependency.
    let bytes = res
        .bytes()
        .await
        .map_err(|e| DrainError::Other(format!("outbox drain failed: {e}")))?;
    let body: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|e| DrainError::Other(format!("outbox drain failed: {e}")))?;
    Ok(OutboxBatch {
        encounter_ids: stream_ids(&body, "encounters"),
        action_ids: stream_ids(&body, "actions"),
        session_ids: stream_ids(&body, "sessions"),
        body,
    })
}

/// One drain cycle: pull the daemon's pending outbox, push it to the cloud,
/// then ack the daemon. Returns how many events moved (0 = outbox empty). The
/// ack is skipped on a failed push, leaving the rows pending for the next
/// cycle; a failed ACK is an error too — the rows are safely cloud-side
/// (idempotent push), but reporting progress past a rejected ack is how a
/// wedged outbox hides behind three "working" legs.
pub(crate) async fn drain_cycle(
    client: &reqwest::Client,
    daemon_base: &str,
    daemon_token: &str,
    state: &SyncState,
    session: &CloudSession,
) -> Result<usize, DrainError> {
    state.ensure_current(session)?;
    let batch =
        fetch_outbox(client, daemon_base, daemon_token, &session.handle)
            .await?;
    state.ensure_current(session)?;
    let moved = batch.moved();
    if moved == 0 {
        return Ok(0);
    }

    let cloud = session.cloud_base.trim_end_matches('/');
    let push = client
        .post(format!("{cloud}/v2/events"))
        .bearer_auth(&session.access_token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(
            serde_json::to_vec(&batch.body).expect("outbox JSON re-serializes"),
        )
        .send()
        .await
        .map_err(|e| DrainError::Other(format!("cloud push failed: {e}")))?;
    state.ensure_current(session)?;
    if push.status() == reqwest::StatusCode::UNAUTHORIZED
        || push.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err(DrainError::Unauthorized);
    }
    if !push.status().is_success() {
        return Err(DrainError::Other(format!(
            "cloud push failed: HTTP {}",
            push.status().as_u16()
        )));
    }

    let daemon = daemon_base.trim_end_matches('/');
    let ack_body = serde_json::json!({
        "encounterIds": batch.encounter_ids,
        "actionIds": batch.action_ids,
        "sessionIds": batch.session_ids,
    });
    let ack = client
        .post(format!("{daemon}/v2/outbox/ack"))
        .header("x-savi-outbox", &session.handle)
        .bearer_auth(daemon_token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(&ack_body).expect("ack JSON serializes"))
        .send()
        .await
        .map_err(|e| DrainError::Other(format!("outbox ack failed: {e}")))?;
    if !ack.status().is_success() {
        return Err(DrainError::Other(format!(
            "outbox ack failed: HTTP {}",
            ack.status().as_u16()
        )));
    }
    Ok(moved)
}

// ── The loop ────────────────────────────────────────────────────────────────
