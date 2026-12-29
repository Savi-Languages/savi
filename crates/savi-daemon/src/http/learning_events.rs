use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HeardBody {
    pub(super) episode_id: String,
    line_id: usize,
    #[allow(dead_code)] // logged with the event source later; accepted now
    pub(super) media_time_ms: Option<i64>,
}

/// Playback exposure (Level 1): every reportable token in the line is stored
/// as a raw `TokenEncounter` (SURFACE form, not lemma — lemmatization is a
/// Level-2 derivation). Complete exposure data is what makes ear-time stats
/// possible; the projection shields Known lemmas. (Only FLAG fan-out filters
/// Known, per the design.)
pub(super) async fn post_heard(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<HeardBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let sidecar = state.load_sidecar(&body.episode_id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let line = sidecar
        .lines
        .iter()
        .find(|l| l.index == body.line_id)
        .ok_or_else(|| {
            ApiError::not_found(format!("line {} not in episode", body.line_id))
        })?;

    let source =
        Some(format!("episode:{}:line:{}", body.episode_id, body.line_id));
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.as_deref());
    let mut n = 0u64;
    for token in analyzer.reportable_lemmas(&line.text) {
        let mut e = TokenEncounter::new(&lang, &token.surface, source.clone());
        e.reading = token.reading;
        e.pos = Some(token.pos);
        store.insert_encounter(&e)?;
        n += 1;
    }
    Ok(Json(serde_json::json!({ "lemmas": n })))
}

/// One glossed-word entry. Pre-SV-20 extensions send bare word strings;
/// SV-20+ sends `{word, gloss}` so the shown label is persisted on the
/// encounter (the reviewer keys sense pairs off it). Untagged: both shapes
/// deserialize from the same field.
///
/// `dwellMs` (2026-08-18) is meaningful only on a HOVER entry: how long the
/// revealed label stayed on screen. Absent means no qualifying dwell is
/// claimed — an old client, or a reveal the user mined from.
#[derive(Deserialize)]
#[serde(untagged)]
enum GlossedEntry {
    Word(String),
    #[serde(rename_all = "camelCase")]
    Labeled {
        word: String,
        gloss: String,
        dwell_ms: Option<i64>,
    },
}

impl GlossedEntry {
    /// (lowercased word key, shown label if any, measured hover dwell if any)
    fn parts(&self) -> (String, Option<String>, Option<i64>) {
        match self {
            GlossedEntry::Word(w) => (w.to_lowercase(), None, None),
            GlossedEntry::Labeled {
                word,
                gloss,
                dwell_ms,
            } => {
                let label = gloss.trim();
                (
                    word.to_lowercase(),
                    (!label.is_empty()).then(|| label.to_string()),
                    // A negative dwell is a clock artifact, not a reading:
                    // drop it rather than let it read as "no dwell claimed"
                    // by accident of sign.
                    dwell_ms.filter(|ms| *ms >= 0),
                )
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WatchedBody {
    pub(super) lang: String,
    pub(super) text: String,
    pub(super) source: Option<String>,
    pub(super) occurred_at_ms: Option<i64>,
    /// Word forms that carried an inline gloss label while the line displayed
    /// (SV-12/13) — stored as `glossed` (passive aided), with the label text
    /// when the extension sends it (SV-20).
    #[serde(default)]
    glossed_words: Vec<GlossedEntry>,
    /// Word forms whose gloss the user revealed on demand (hover) — stored as
    /// `hover_glossed` (active lookup). An inline label wins when a word
    /// appears in both lists (it was already on screen).
    #[serde(default)]
    hover_glossed_words: Vec<GlossedEntry>,
}

/// Watch-time exposure (Level 1): the extension posts each subtitle line as it
/// is displayed. Unlike `heard`, no stored episode exists yet during live
/// watching, so the line arrives as raw text + language and is tokenized at
/// receipt. Same storage contract as `heard`: raw SURFACE tokens, noise
/// filtered, lemmatization deferred to Level 2.
pub(super) async fn post_watched(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<WatchedBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.text.trim().is_empty() {
        return Err(ApiError::bad_request("text must not be blank"));
    }
    use savi_core::encounter::EncounterContext;

    // Capture heartbeat: watched lines flow steadily during real watching —
    // for audio-less captures they're the ONLY steady signal — so an open
    // session for this episode is alive, not an orphan. Source shape:
    // `watch:<episodeId>:<lineStartMs>`.
    if let Some(rest) = body
        .source
        .as_deref()
        .and_then(|s| s.strip_prefix("watch:"))
    {
        if let Some(episode_id) = rest.rsplit_once(':').map(|(id, _)| id) {
            capture::CaptureManager::global(&state.config.library_dir)
                .touch(&capture::safe(episode_id));
        }
        // …and the same steady signal tells ambient capture to leave the
        // browser alone: this line is already being recorded, from subtitles,
        // far better than ASR could.
        state.note_browser_activity();
    }

    let lang = normalize_lang(&body.lang);
    let analyzer = state.analyzer(&lang)?;
    let glossed_words: std::collections::HashMap<String, Option<String>> = body
        .glossed_words
        .iter()
        .map(|e| {
            let (word, label, _) = e.parts();
            (word, label)
        })
        .collect();
    let hover_words: std::collections::HashMap<
        String,
        (Option<String>, Option<i64>),
    > = body
        .hover_glossed_words
        .iter()
        .map(|e| {
            let (word, label, dwell) = e.parts();
            (word, (label, dwell))
        })
        .collect();

    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.as_deref());
    let mut n = 0u64;
    let mut glossed_n = 0u64;
    let mut hover_n = 0u64;
    for token in analyzer.reportable_lemmas(&body.text) {
        let mut e =
            TokenEncounter::new(&lang, &token.surface, body.source.clone());
        e.reading = token.reading;
        e.pos = Some(token.pos);
        let key = token.surface.to_lowercase();
        // Inline label wins: if it was on screen, the exposure was passive
        // regardless of a (redundant) hover.
        e.encounter_context = if let Some(label) = glossed_words.get(&key) {
            glossed_n += 1;
            e.gloss = label.clone();
            EncounterContext::Glossed
        } else if let Some((label, dwell)) = hover_words.get(&key) {
            hover_n += 1;
            e.gloss = label.clone();
            e.hover_dwell_ms = *dwell;
            EncounterContext::HoverGlossed
        } else {
            EncounterContext::Bare
        };
        // Only if it is believable. A client that sends a MEDIA time here
        // (1711 ms = 1.7 s into an episode) poisons the word's memory state
        // permanently: the log is append-only, so a bad instant cannot be
        // edited out later. Falling back to the daemon's own clock loses a
        // little precision and keeps the row usable.
        if let Some(at) = body
            .occurred_at_ms
            .filter(|at| savi_core::review::plausible_instant(*at))
        {
            e.occurred_at_ms = at;
        }
        store.insert_encounter(&e)?;
        n += 1;
    }
    Ok(Json(serde_json::json!({ "tokens": n,
             "glossed": glossed_n,
             "hoverGlossed": hover_n })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SessionBody {
    /// Client-generated UUID. REQUIRED — unlike the other write routes, which
    /// mint ids server-side. A session carries minutes of credit, so a retry
    /// after a dropped response must land on the same row rather than
    /// double-crediting; the client owns the identity that makes that work.
    pub(super) id: String,
    pub(super) kind: String,
    pub(super) lang: String,
    pub(super) source: Option<String>,
    pub(super) engaged_ms: i64,
    started_at_ms: i64,
    ended_at_ms: i64,
    /// Device UTC offset in minutes east of UTC at capture time.
    #[serde(default)]
    pub(super) tz_offset_min: i32,
    /// Speech-exposure stats for measured WPM (SV-30): overlap-merged speech
    /// ms + raw whitespace tokens of the cues played during this block, and
    /// the gloss environment. All optional — emitters that can't measure send
    /// nothing, and `sanitize` drops incoherent halves.
    #[serde(default)]
    speaking_ms: Option<i64>,
    #[serde(default)]
    spoken_token_count: Option<i64>,
    /// `"bare"` | `"glossed"`; anything else degrades to absent.
    #[serde(default)]
    gloss_mode: Option<String>,
}

/// Engaged learning time (SV-21): the extension posts one finished block of
/// actively-engaged time. The clock lives client-side — only the page can see
/// playback state, visibility, focus, and interaction — so this route just
/// validates and stores.
pub(super) async fn post_events_session(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<SessionBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.id.trim().is_empty() {
        return Err(ApiError::bad_request("id must not be blank"));
    }
    let Some(kind) = savi_core::engagement::ActivityKind::parse(&body.kind)
    else {
        return Err(ApiError::bad_request("unknown activity kind"));
    };

    let mut session = savi_core::engagement::EngagementSession {
        id: body.id,
        kind,
        lang: normalize_lang(&body.lang),
        source: body.source.clone(),
        engaged_ms: body.engaged_ms,
        started_at_ms: body.started_at_ms,
        ended_at_ms: body.ended_at_ms,
        tz_offset_min: body.tz_offset_min,
        speaking_ms: body.speaking_ms,
        spoken_token_count: body.spoken_token_count,
        gloss_mode: body
            .gloss_mode
            .as_deref()
            .and_then(savi_core::engagement::GlossMode::parse),
        created_at_ms: savi_core::event::now_ms(),
    };

    // Clamp, don't reject (see EngagementSession::sanitize): this row is
    // already in the client's hands and a 4xx would just have it retried
    // forever. A row with nothing creditable left is accepted and dropped.
    if !session.sanitize(savi_core::event::now_ms()) {
        return Ok(Json(
            serde_json::json!({ "ok": true, "stored": false, "engagedMs": 0 }),
        ));
    }

    // Capture heartbeat, same as `watched`. This matters most in exactly the
    // case watched-lines can't cover: a long pause spent studying one line
    // emits no new lines at all, so without this the orphan sweep could
    // auto-finish a capture the user is actively working through.
    if let Some(episode_id) = body
        .source
        .as_deref()
        .and_then(|s| s.strip_prefix("watch:"))
    {
        capture::CaptureManager::global(&state.config.library_dir)
            .touch(&capture::safe(episode_id));
    }

    let engaged_ms = session.engaged_ms;
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.as_deref());
    store.insert_session(&session)?;
    Ok(Json(serde_json::json!({ "ok": true,
             "stored": true,
             "engagedMs": engaged_ms })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FlagBody {
    pub(super) episode_id: String,
    line_id: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FlaggedLemma {
    lemma: String,
    reading: Option<String>,
    bucket: Option<Bucket>,
}

/// Line flag: fan out per-lemma `flagged` events ONLY for non-Known lemmas
/// (design: flagging a line must not demote words the user already knows).
pub(super) async fn post_flag(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<FlagBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let sidecar = state.load_sidecar(&body.episode_id)?;
    let lang = state.episode_lang(&sidecar);
    let analyzer = state.analyzer(&lang)?;
    let line = sidecar
        .lines
        .iter()
        .find(|l| l.index == body.line_id)
        .ok_or_else(|| {
            ApiError::not_found(format!("line {} not in episode", body.line_id))
        })?;

    let source =
        Some(format!("episode:{}:line:{}", body.episode_id, body.line_id));
    let store = state.store.lock().unwrap();
    // One Level-2 pass over the user's history gives every lemma's prior
    // bucket, so the Known shield is applied without a per-token DB round-trip.
    let prior = savi_core::vocab::buckets(&*store, &lang, |e| {
        analyzer
            .reportable_lemmas(&e.surface)
            .into_iter()
            .next()
            .map(|t| t.lemma)
    })?;
    let store = store.outbox(owner.as_deref());
    let mut flagged = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for token in analyzer.reportable_lemmas(&line.text) {
        let bucket = prior.get(&token.lemma).copied();
        if bucket == Some(Bucket::Known) || !seen.insert(token.lemma.clone()) {
            continue;
        }
        store.insert_action(&LearningAction::flagged(
            &lang,
            &token.lemma,
            source.clone(),
        ))?;
        flagged.push(FlaggedLemma {
            lemma: token.lemma,
            reading: token.reading,
            bucket,
        });
    }
    Ok(Json(serde_json::json!({ "flagged": flagged })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MarkKnownBody {
    pub(super) lang: String,
    pub(super) lemma: String,
}

pub(super) async fn post_mark_known(
    State(state): State<Arc<AppState>>,
    Extension(EventOwner(owner)): Extension<EventOwner>,
    Json(body): Json<MarkKnownBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let store = state.store.lock().unwrap();
    let store = store.outbox(owner.as_deref());
    store.insert_action(&LearningAction::marked_known(
        &body.lang,
        &body.lemma,
    ))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}
