use super::{
    now_ms, ApiError, ApiResult, AppState, Arc, AuthUser, Deserialize,
    EventBatch, Json, LearningAction, PushResponse, State, TokenEncounter,
};

const HEARD_KEY_PREFIX: &str = "savi.heard.v1:";

/// `POST /v2/events` — idempotent batch ingest for the authenticated user.
pub async fn post_events(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(batch): Json<EventBatch>,
) -> ApiResult<Json<PushResponse>> {
    // The server derives listened-token IDs. Client batches cannot claim them.
    if batch
        .encounters
        .iter()
        .map(|e| &e.id)
        .chain(batch.actions.iter().map(|a| &a.id))
        .chain(batch.sessions.iter().map(|s| &s.id))
        .chain(batch.reviews.iter().map(|r| &r.id))
        .any(|id| id.starts_with(HEARD_KEY_PREFIX))
    {
        return Err(ApiError::bad_request("reserved playback ID"));
    }
    Ok(Json(ingest(&state, &user, batch).await?))
}

/// Store a batch and drop this user's cached projections IF anything actually
/// landed (SV-26).
///
/// The `stored` check is load-bearing, not an optimisation: ingest is
/// idempotent on the client UUID (`ON CONFLICT DO NOTHING`), so a replayed
/// batch — which the push-only sync protocol makes routine — stores zero rows
/// and changes no projection. Keying invalidation off the request ARRIVING
/// would re-fold the whole history on every retry.
pub(crate) async fn ingest(
    state: &Arc<AppState>,
    user: &str,
    batch: EventBatch,
) -> Result<PushResponse, ApiError> {
    let changes_knowledge =
        batch.actions.iter().any(crate::store::is_word_correction);
    let response = state.store.ingest(user, batch).await?;
    if response.stored > 0 {
        state.deck_cache.invalidate_user(user);
        if changes_knowledge {
            state.deck_cache.invalidate_knowledge(user);
        }
    }
    Ok(response)
}

#[derive(Deserialize)]
pub struct MarkKnownBody {
    lang: String,
    lemma: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeardTextBody {
    /// One immutable listen. Omitted by clients without a durable outbox.
    event_id: Option<String>,
    lang: String,
    /// The subtitle line text — the cloud tokenizes it (the client on web /
    /// phone has no analyzer). For a LOCAL episode the daemon does this from
    /// its sidecar; this is the same thing for a Drive-sourced episode.
    text: String,
    source: Option<String>,
    occurred_at_ms: Option<i64>,
    /// Context applied to EVERY token in `text`. Absent = `bare`, which is
    /// what playback exposure has always meant and what old clients send.
    ///
    /// The reviewer uses `line_incidental` here: playing an example line is
    /// real exposure for the words in it, but shallow — attention was on the
    /// card's word, not on them.
    encounter_context: Option<savi_core::encounter::EncounterContext>,
    /// One token to treat differently, matched case-insensitively against the
    /// analyzer's surface. The reviewer names the card's own word, so the line
    /// it appeared in does not record it as incidental — it was the point.
    focus_surface: Option<String>,
    /// Context for `focus_surface`. Ignored without it.
    focus_context: Option<savi_core::encounter::EncounterContext>,
    /// Record ONLY the tokens with these surfaces (case-insensitive); absent
    /// = every reportable token, as always.
    ///
    /// For a line that must be credited in parts — scene practice splits the
    /// learner's own sentence into words recalled and words copied off the
    /// screen, and each part has its own source. Posting each part as its own
    /// text used to mean the analyzer read `昨日 、 学校 へ 行っ た 。`, a
    /// string nobody said; sending the whole sentence with a filter keeps it
    /// analyzing what was actually said.
    #[serde(default)]
    only_surfaces: Option<Vec<String>>,
}

/// Base language subtag ("ja-CC" → "ja"), matching the daemon's normalize.
pub(crate) fn base_lang(lang: &str) -> String {
    lang.split(['-', '_'])
        .next()
        .unwrap_or(lang)
        .trim()
        .to_lowercase()
}

/// Persisted Android outboxes require an acknowledgement. An older server
/// cannot silently accept these writes as fresh listens on every retry.
pub async fn post_heard_once(
    state: State<Arc<AppState>>,
    user: AuthUser,
    body: Json<HeardTextBody>,
) -> ApiResult<Json<serde_json::Value>> {
    if body.event_id.is_none() {
        return Err(ApiError::bad_request("eventId is required"));
    }
    post_heard(state, user, body).await
}

// Stable on every server. The primary key spans all accounts. Tuple encoding
// keeps the fields separate even when an account or event ID contains ':'.
fn heard_token_id(user: &str, event: &str, index: usize) -> String {
    let key = serde_json::to_vec(&("savi.heard.v1", user, event, index))
        .expect("strings and token indexes are JSON serializable");
    let id = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, &key);
    format!("{HEARD_KEY_PREFIX}{id}")
}

/// `POST /v2/events/heard` — playback exposure for a Drive-sourced episode
/// (web / phone, no daemon). Tokenizes the line with the SAME savi-core
/// analyzer the daemon runs and ingests one Level-1 `TokenEncounter` per
/// reportable token, so passive listening still feeds the word report. A
/// language without an analyzer records nothing (returns 0). With an event ID,
/// retries reuse the same token keys. Without one each play is distinct.
pub async fn post_heard(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<HeardTextBody>,
) -> ApiResult<Json<serde_json::Value>> {
    if let Some(id) = body.event_id.as_deref() {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
        {
            return Err(ApiError::bad_request(
                "eventId must be 1-128 ASCII letters, digits, or -_.:",
            ));
        }
        let occurred = body.occurred_at_ms.ok_or_else(|| {
            ApiError::bad_request("occurredAtMs is required with eventId")
        })?;
        if occurred > now_ms().saturating_add(300_000) {
            return Err(ApiError::bad_request(
                "occurredAtMs is more than five minutes in the future",
            ));
        }
    }
    let lang = base_lang(&body.lang);
    let default_ctx = body.encounter_context.unwrap_or_default();
    let focus = body.focus_surface.as_deref().map(str::to_lowercase);
    let only: Option<std::collections::HashSet<String>> = body
        .only_surfaces
        .as_ref()
        .map(|list| list.iter().map(|s| s.to_lowercase()).collect());
    let mut encounters = Vec::new();
    if let Some(analyzer) = state.analyzers.get(&lang) {
        // Count positions before filtering. Equal words in a single line
        // are distinct exposures, and a partial retry must fill only gaps.
        let tokens = analyzer.reportable_lemmas(&body.text);
        for (index, token) in tokens.into_iter().enumerate() {
            if only
                .as_ref()
                .is_some_and(|o| !o.contains(&token.surface.to_lowercase()))
            {
                continue;
            }
            let mut e =
                TokenEncounter::new(&lang, &token.surface, body.source.clone());
            if let Some(id) = body.event_id.as_deref() {
                e.id = heard_token_id(&user, id, index);
            }
            e.reading = token.reading;
            e.pos = Some(token.pos);
            e.encounter_context = match (&focus, body.focus_context) {
                (Some(f), Some(ctx)) if *f == token.surface.to_lowercase() => {
                    ctx
                }
                _ => default_ctx,
            };
            if let Some(ms) = body.occurred_at_ms {
                e.occurred_at_ms = ms;
            }
            encounters.push(e);
        }
    }
    let lemmas = encounters.len();
    ingest(
        &state,
        &user,
        EventBatch {
            encounters,
            ..Default::default()
        },
    )
    .await?;
    // This counts analyzed tokens, even when ingest stored zero new rows.
    Ok(Json(match body.event_id {
        Some(id) => serde_json::json!({ "lemmas": lemmas, "eventId": id }),
        None => serde_json::json!({ "lemmas": lemmas }),
    }))
}

/// `POST /v2/words/mark-known` — record a one-tap "I know this" as a
/// `marked_known` action for the authenticated user, then ingest it. The web
/// client writes straight to the cloud (the daemon writes locally and syncs);
/// the path mirrors the daemon so the shared UI is unchanged.
pub async fn post_mark_known(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Json(body): Json<MarkKnownBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let action = LearningAction::marked_known(&body.lang, &body.lemma);
    ingest(
        &state,
        &user,
        EventBatch {
            actions: vec![action],
            ..Default::default()
        },
    )
    .await?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ── SV-20: the Anki-style word reviewer ─────────────────────────────────────
