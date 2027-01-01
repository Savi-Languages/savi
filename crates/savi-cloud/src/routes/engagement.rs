use super::{
    base_lang, bucket_over, is_deliberate_bundle, now_ms, projections, review,
    speech_over, top_sources_over, totals_over, ActivityKind, ApiError,
    ApiResult, AppState, Arc, AuthUser, BTreeMap, Bucket, Deserialize,
    EngagementBucket, EngagementByKind, EngagementSession, Json, Query,
    Serialize, SourceTotal, SpeechByKind, State, DEFAULT_BUCKET_MS,
};

/// Longest quiet stretch between two audible runs of a deliberate-practice app
/// that still counts as the same sitting.
///
/// The daemon already credits thinking pauses up to a minute inside a run; a
/// longer think closes the run and the time between rows vanished. Drill apps
/// are exactly the apps where that loss is systematic — a Rosetta exercise is
/// a short prompt, a long think, an answer — so for apps the user has NAMED as
/// practice, the stats read credits inter-run gaps up to this bound. Ten
/// minutes: long enough for a hard exercise or a sip of coffee, short enough
/// that walking away reads as walking away.
const DELIBERATE_GAP_BRIDGE_MS: i64 = 10 * 60_000;

/// Synthesize practice-time rows for the gaps between consecutive ambient runs
/// of the user's deliberate apps (see [`DELIBERATE_GAP_BRIDGE_MS`]). Read-time
/// only — the synthetic rows are folded like any others and never stored, so
/// changing the list (or this rule) reinterprets history rather than rewriting
/// it. Gap rows carry no speech stats: nothing was heard in them, and measured
/// WPM must stay a statement about transcribed speech.
fn bridge_deliberate_gaps(
    raw: &[EngagementSession],
    deliberate: &[String],
) -> Vec<EngagementSession> {
    let mut by_source: BTreeMap<&str, Vec<&EngagementSession>> =
        BTreeMap::new();
    for s in raw {
        if s.kind != ActivityKind::Ambient {
            continue;
        }
        let Some(src) = s.source.as_deref() else {
            continue;
        };
        let Some(bundle) = src.strip_prefix("ambient:") else {
            continue;
        };
        if is_deliberate_bundle(&bundle.to_ascii_lowercase(), deliberate) {
            by_source.entry(src).or_default().push(s);
        }
    }

    let mut out = Vec::new();
    for (src, mut list) in by_source {
        list.sort_by_key(|s| s.started_at_ms);
        for pair in list.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let gap = b.started_at_ms - a.ended_at_ms;
            if gap <= 0 || gap > DELIBERATE_GAP_BRIDGE_MS {
                continue;
            }
            out.push(EngagementSession {
                // Synthetic and read-only — the id never reaches storage; it
                // only has to be distinct within this response.
                id: format!("bridge:{src}:{}", a.ended_at_ms),
                kind: ActivityKind::Flashcard,
                lang: a.lang.clone(),
                source: Some(src.to_string()),
                engaged_ms: gap,
                started_at_ms: a.ended_at_ms,
                ended_at_ms: b.started_at_ms,
                tz_offset_min: a.tz_offset_min,
                speaking_ms: None,
                spoken_token_count: None,
                gloss_mode: None,
                created_at_ms: a.ended_at_ms,
            });
        }
    }
    out
}

/// The user's deliberate-practice app list, lowercased.
///
/// Stored as a COMMA-SEPARATED STRING, not an array: the SV-16 settings
/// decomposition flattens values into typed scalar leaves and rejects arrays
/// outright (`flatten` returns an error for them).
async fn deliberate_apps(state: &Arc<AppState>, user: &str) -> Vec<String> {
    let Ok(settings) = state.store.settings(user).await else {
        return Vec::new();
    };
    let Some(row) = settings.get("engagement") else {
        return Vec::new();
    };
    let raw = row
        .value
        .get("deliberateApps")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    raw.split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Longest window the stats read will serve. The only unbounded-work surface
/// here, so it gets an explicit ceiling rather than a promise of good clients.
const MAX_STATS_WINDOW_MS: i64 = 730 * 86_400_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngagementQuery {
    /// Optional language filter; omitted = every language.
    lang: Option<String>,
    /// Window start, epoch ms (UTC), inclusive.
    from_ms: i64,
    /// Window end, epoch ms (UTC), exclusive.
    to_ms: i64,
    /// Bucket width in ms. Defaults to 15 minutes; see the response docs for
    /// why that specific grain.
    bucket_ms: Option<i64>,
    #[serde(default)]
    include_reading: bool,
}

/// `source` prefix of a date-only Netflix import session
/// (`import:netflix:<tmdb>:<episode>:<YYYY-MM-DD>:<record>`). Never a
/// measured bucket — see `EngagementReport::imported_days`.
const IMPORT_SOURCE_PREFIX: &str = "import:netflix:";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDay {
    date: String,
    estimated_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngagementReport {
    #[serde(skip_serializing_if = "Option::is_none")]
    reading_word_encounters: Option<Vec<ReadingCount>>,
    /// Date-only runtime estimates; never part of measured buckets, speech, or
    /// streaks.
    imported_days: Vec<ImportedDay>,
    /// Sparse `(bucketStart, kind)` totals — empty buckets are absent.
    buckets: Vec<EngagementBucket>,
    bucket_ms: i64,
    /// Totals across the window, by kind.
    totals: EngagementByKind,
    /// Heaviest provenances in the window (what the time went to).
    top_sources: Vec<SourceTotal>,
    /// Speech-exposure sums by kind (SV-30 measured WPM). Sessions without
    /// stats contribute nothing here — a zero sum means "no data", and the
    /// client must not read it as 0 WPM.
    speech: SpeechByKind,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReadingCount {
    bucket_start_ms: i64,
    count: i64,
}

/// `GET /v2/stats/engagement` — engaged learning time, in **UTC buckets**.
///
/// This endpoint deliberately performs no calendar arithmetic and returns no
/// date arithmetic for measured time. It takes a half-open window of UTC
/// instants and answers with fixed-width UTC buckets; the CLIENT cuts local
/// days out of those with a real IANA timezone. That is the only layer that can
/// get DST, half-hour zones, and historical rule changes right — and doing it
/// here would mean shipping a tzdata copy inside the binary that silently goes
/// stale between deploys.
///
/// The default 15-minute grain is what makes that division lossless: every UTC
/// offset in real-world use is a whole multiple of 15 minutes (+05:30 India,
/// +05:45 Nepal, +12:45 Chatham), so any local midnight falls exactly on a
/// bucket boundary.
pub async fn get_stats_engagement(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<EngagementQuery>,
) -> ApiResult<Json<EngagementReport>> {
    if q.to_ms <= q.from_ms {
        return Err(ApiError::bad_request("toMs must be greater than fromMs"));
    }
    if q.to_ms.checked_sub(q.from_ms).unwrap_or(i64::MAX) > MAX_STATS_WINDOW_MS
    {
        return Err(ApiError::bad_request("window too large (max 730 days)"));
    }
    let bucket_ms = q.bucket_ms.unwrap_or(DEFAULT_BUCKET_MS);
    if bucket_ms <= 0 {
        return Err(ApiError::bad_request("bucketMs must be positive"));
    }

    // Pre-aggregated in the STORE to (bucket, kind, source) — Postgres returns
    // a few hundred rows instead of every session. The folds below are
    // untouched: `bucket_over` attributes a session wholly to its
    // `started_at_ms` bucket, and all four are sums keyed on subsets of that
    // grain, so they cannot tell a group from the rows it replaces.
    //
    // Measured first (`savi-core/tests/engagement_scale.rs`): 200k sessions
    // fold in 21ms, so the projection was never the cost — transferring ~10MB
    // of rows out of Postgres was. That is also why this is a query change and
    // not the rollup TABLE originally sketched: there is no CPU to save, and a
    // materialised table would have bought staleness and a migration for it.
    //
    // Two reads, not one: the imports are read over a window padded a day
    // either side, so a date-only import keeps its recorded calendar date when
    // the viewer changes timezone (clients trim `importedDays` by DATE). The
    // measured window cannot be cut out of that padded rollup after the fact —
    // filtering on synthetic bucket starts would drop valid sessions in a
    // partial first bucket — and the padded read must not transfer the whole
    // rollup a second time to keep a handful of import groups (SV-49), so it
    // is filtered to the import prefix in the STORE.
    let (measured, imported_groups) = tokio::try_join!(
        state.store.sessions_rolled_up(
            &user,
            q.lang.as_deref(),
            q.from_ms,
            q.to_ms,
            bucket_ms
        ),
        state.store.sessions_rolled_up_by_source_prefix(
            &user,
            q.lang.as_deref(),
            q.from_ms.saturating_sub(86_400_000),
            q.to_ms.saturating_add(86_400_000),
            bucket_ms,
            IMPORT_SOURCE_PREFIX,
        ),
    )?;
    let mut sessions: Vec<_> = measured
        .into_iter()
        .filter(|s| {
            !s.source
                .as_deref()
                .is_some_and(|source| source.starts_with(IMPORT_SOURCE_PREFIX))
        })
        .collect();

    let mut imported: std::collections::BTreeMap<String, i64> =
        Default::default();
    for s in &imported_groups {
        if let Some(date) = s
            .source
            .as_deref()
            .and_then(|source| source.rsplit(':').nth(1))
        {
            if date.len() == 10
                && date.as_bytes()[4] == b'-'
                && date.as_bytes()[7] == b'-'
            {
                *imported.entry(date.to_owned()).or_default() += s.engaged_ms;
            }
        }
    }

    // Per-app reclassification (founder request). The OS tap cannot tell an
    // app that drills you from one playing background music — both are just
    // audio — so the user names the deliberate ones and this re-projects them
    // at READ time. The stored events are untouched: changing the list
    // reinterprets history rather than rewriting it, which is the whole reason
    // Level 2 is recomputed rather than stored.
    let deliberate = deliberate_apps(&state, &user).await;
    if !deliberate.is_empty() {
        for s in sessions.iter_mut() {
            if s.kind != ActivityKind::Ambient {
                continue;
            }
            let Some(bundle) =
                s.source.as_deref().and_then(|x| x.strip_prefix("ambient:"))
            else {
                continue;
            };
            let bundle = bundle.to_ascii_lowercase();
            if is_deliberate_bundle(&bundle, &deliberate) {
                s.kind = ActivityKind::Flashcard;
            }
        }

        // Thinking-time bridging needs the gaps BETWEEN sessions, which the
        // rollup above deliberately erased — so this one case re-reads raw
        // rows. Only when apps are actually named, and only the NAMED apps'
        // ambient rows (SV-49): this used to re-fetch every session in the
        // window to keep a handful, which at ~100 stats reads/day × ~1,050
        // rows was ~24 MB/day of egress the response never contained.
        let raw = state
            .store
            .deliberate_ambient_sessions(
                &user,
                q.lang.as_deref(),
                q.from_ms,
                q.to_ms,
                &deliberate,
            )
            .await?;
        sessions.extend(bridge_deliberate_gaps(&raw, &deliberate));
    }

    // Reader emits Japanese word exposures, not durations. Limit the
    // optional rollup to the visible 90 days plus room for offset changes.
    // Keep the time report useful if this independent read fails.
    let reading_word_encounters = if q.include_reading
        && matches!(q.lang.as_deref(), None | Some("ja"))
        && q.from_ms >= 0
        && q.to_ms - q.from_ms <= 91 * 86_400_000
    {
        state
            .store
            .reader_counts(&user, q.from_ms, q.to_ms)
            .await
            .ok()
            .map(|rows| {
                rows.into_iter()
                    .map(|(bucket_start_ms, count)| ReadingCount {
                        bucket_start_ms,
                        count,
                    })
                    .collect()
            })
    } else {
        None
    };
    Ok(Json(EngagementReport {
        reading_word_encounters,
        imported_days: imported
            .into_iter()
            .map(|(date, estimated_ms)| ImportedDay { date, estimated_ms })
            .collect(),
        buckets: bucket_over(&sessions, bucket_ms),
        bucket_ms,
        totals: totals_over(&sessions),
        top_sources: top_sources_over(&sessions),
        // After the deliberate-apps reclassification above, on purpose: a
        // drilled app's speech lands under flashcard, keeping it out of any
        // watch/relisten WPM average.
        speech: speech_over(&sessions),
    }))
}

/// Bounded raw session history for import reconciliation. No other user's data
/// and no truncated success: an oversized window must be split by the caller.
pub async fn get_session_history(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<EngagementQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let span = q.to_ms.checked_sub(q.from_ms).unwrap_or(i64::MAX);
    if span <= 0 || span > 31 * 86_400_000 {
        return Err(ApiError::bad_request(
            "history windows must be between 1 ms and 31 days",
        ));
    }
    let sessions = state
        .store
        .sessions(&user, q.lang.as_deref(), q.from_ms, q.to_ms)
        .await?;
    if sessions.len() > 50_000 {
        return Err(ApiError::bad_request(
            "too many sessions; request a smaller date window",
        ));
    }
    Ok(Json(serde_json::json!({ "sessions": sessions })))
}

// The Saved library keeps covered vocabulary. Apply the practice filter
// only after counting bookmarks in the same non-retired snapshot.
fn personal_counts(
    mut items: Vec<crate::watch_review::WatchItem>,
    knowledge: &[crate::review_pipeline::Knowledge],
    now: i64,
) -> (usize, usize) {
    let saved = items
        .iter()
        .filter(|i| crate::watch_review::is_saved(i))
        .count();
    crate::review_pipeline::filter_known(&mut items, knowledge);
    let due = items
        .iter()
        .filter(|i| {
            !i.dismissed
                && i.state == "scheduled"
                && i.feedback.as_deref() != Some("already_known")
                && i.due_at_ms <= now
        })
        .count();
    (saved, due)
}

/// One small read for the extension and companion. Time is measured today,
/// vocabulary and saves are current totals, due is episode review only.
pub async fn personal_stats(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Query(q): Query<EngagementQuery>,
) -> ApiResult<Json<serde_json::Value>> {
    let lang = base_lang(q.lang.as_deref().unwrap_or_default());
    let span = q.to_ms.checked_sub(q.from_ms).unwrap_or(0);
    if !(2..=8).contains(&lang.len())
        || !lang.bytes().all(|c| c.is_ascii_lowercase())
        || !(1..=27 * 3_600_000).contains(&span)
        || q.from_ms < 0
    {
        return Err(ApiError::bad_request("expected language and local day"));
    }
    let activity = state
        .store
        .sessions_rolled_up(
            &user,
            Some(&lang),
            q.from_ms,
            q.to_ms,
            DEFAULT_BUCKET_MS,
        )
        .await?;
    let measured = activity
        .iter()
        .filter(|s| {
            !s.source
                .as_deref()
                .is_some_and(|s| s.starts_with(IMPORT_SOURCE_PREFIX))
        })
        .map(|s| s.engaged_ms)
        .sum::<i64>();
    let items = state
        .store
        .watch_review_scoped(
            &user,
            crate::watch_review::ReviewScope::PersonalStats(&lang),
        )
        .await?;
    let forms: Vec<_> = items
        .iter()
        .filter_map(|i| i.learning_point.as_ref())
        .flat_map(|p| p.forms.iter().cloned())
        .collect();
    let knowledge = state.store.review_knowledge(&user, &forms).await?;
    let (saved, due) = personal_counts(items, &knowledge, now_ms());
    let known = if state.analyzers.get(&lang).is_some() {
        let p = projections(&state, &user, &lang).await?;
        Some(
            review::bucket_standings(&p.deck, &p.aggs)
                .values()
                .filter(|s| matches!(s.bucket, Bucket::Known))
                .count(),
        )
    } else {
        None
    };
    Ok(Json(serde_json::json!({
        "lang":lang,"fromMs":q.from_ms,"toMs":q.to_ms,"measuredMs":measured,
        "known":known,"saved":saved,"due":due
    })))
}
