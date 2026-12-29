use super::{
    base_lang, now_ms, projections, review, ApiError, ApiResult, AppState, Arc,
    AuthUser, Bucket, Deserialize, Json, Path, Query, Serialize, State,
};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BandCoverage {
    /// 1-based; band 1 is the commonest 1000 words of the source corpus.
    band: u32,
    /// e.g. "1–1000" — the RANK range, which is what the band means.
    label: String,
    /// The bin's half-open rank interval, `[start_rank, end_rank)`. Sent
    /// explicitly so the client can draw a real histogram — ticks on the bin
    /// EDGES — without re-deriving `BAND_SIZE`, which would silently mislabel
    /// every axis the day that constant changes. `0`/`0` on the off-list row,
    /// which has no position on the rank axis.
    start_rank: u32,
    end_rank: u32,
    /// Distinct reportable lemmas the band actually contains. The denominator:
    /// far below 1000, because function words are filtered out.
    total: u32,
    known: u32,
    word_box: u32,
    new: u32,
    /// Banded lemmas with no evidence at all — the room left to grow, and the
    /// whole point of showing a denominator.
    untracked: u32,
}

/// Fallback windows when the client sends no cutoffs: rolling 24-hour
/// multiples. Correct only as a default for a caller that has no timezone —
/// `curl`, an older client — and NOT what "today" means to a person.
const GAIN_WINDOWS_DAYS: [i64; 4] = [1, 7, 30, 90];

/// Most cutoffs one request may ask for. Each costs a replay of the log
/// prefix, so this is the bound on that work.
const MAX_GAIN_WINDOWS: usize = 6;

/// Words that ENTERED each bucket during a window.
///
/// Entry, not membership: a word that was `new` at the window start and is
/// `word_box` now counts as learning gained, and does not also count as seen
/// gained. So the three numbers describe movement, and a word contributes to
/// at most one of them per window.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WindowGain {
    /// The instant this window opens — echoed back verbatim so the client can
    /// match a row to the cutoff it asked for. It is the CLIENT that knows
    /// what "today" means, so it is the client that names the window.
    from_ms: i64,
    known: u32,
    word_box: u32,
    new: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistributionQuery {
    /// Comma-separated epoch-ms instants to measure gains from.
    ///
    /// The client computes these from its own local midnights, because a
    /// local day is a calendar fact and this server deliberately performs no
    /// calendar arithmetic — the same contract `GET /v2/stats/engagement`
    /// documents. Rolling 24-hour multiples were the original implementation
    /// and were wrong for exactly the reason that rule exists: at 23:00 a
    /// "Today" window that starts `now - 24h` is mostly yesterday.
    #[serde(default)]
    gains_from: Option<String>,
}

/// Headline counts for the Words tab — the same role the Total/Streak row
/// plays on the Learning Time tab.
///
/// Counted over the user's WHOLE vocabulary, not just the banded part: a word
/// too rare for the frequency list is still a word you know, and a summary
/// that silently excluded it would disagree with the word list underneath it.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WordsSummary {
    known: u32,
    word_box: u32,
    new: u32,
    /// Every lemma with any evidence — the three above summed.
    tracked: u32,
    /// Bucket entries per window, in `GAIN_WINDOWS_DAYS` order.
    gains: Vec<WindowGain>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DistributionResponse {
    /// Headline counts + the last-30-days rates.
    summary: WordsSummary,
    bands: Vec<BandCoverage>,
    /// Lemmas the user has met that are rarer than the shipped list reaches
    /// (or are proper nouns / typos). Not a band — they have no denominator.
    off_list: BandCoverage,
    /// Semantic domains (WordNet supersenses), commonest first. Empty for a
    /// language with no shipped map.
    supersenses: Vec<DomainCoverage>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DomainCoverage {
    /// WordNet's lexicographer file, e.g. `noun.food`.
    domain: String,
    /// Display form with the POS prefix stripped, e.g. `Food`.
    label: String,
    known: u32,
    word_box: u32,
    new: u32,
}

/// `GET /v2/words/{lang}/distribution` — Nation-style lexical coverage.
///
/// Deliberately NOT folded into `/v2/words/{lang}/report`: that is a hot path
/// hit on every gloss decision, and this would force the frequency table into
/// each of those calls for data no glosser needs.
///
/// Answers `501` for a language with no shipped frequency list, which the UI
/// renders as "not available for this language" rather than an error.
pub async fn get_words_distribution(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
    Query(q): Query<DistributionQuery>,
) -> ApiResult<Json<DistributionResponse>> {
    let lang = base_lang(&lang);
    // Both 501s BEFORE any work: a language with no analyzer or no frequency
    // list can never produce a response, so it must not fold anything first.
    if state.analyzers.get(&lang).is_none() {
        return Err(ApiError::not_implemented("no analyzer for this language"));
    }
    if crate::frequency::bands_for(
        &lang,
        state.analyzers.get(&lang).unwrap().as_ref(),
    )
    .is_none()
    {
        return Err(ApiError::not_implemented(
            "no frequency list for this language",
        ));
    }

    let cutoffs = gain_cutoffs(&q, now_ms())?;
    // The fold FIRST — it is already single-flighted and usually a memory hit,
    // and its identity is what stamps the cached response below.
    let projections = projections(&state, &user, &lang).await?;
    let version = (projections.folded_through_seq, projections.folded_rows);
    let key = format!(
        "{}:knowledge:{}",
        distribution_key(&user, &lang, &cutoffs),
        projections.knowledge_revision
    );

    if let Some(hit) = state.distribution_cache.get(&key, version) {
        return Ok(Json((*hit).clone()));
    }
    // SINGLE-FLIGHT, the half `deck_cache` never covered. The Words tab issues
    // this request twice concurrently (`<React.StrictMode>` mounts
    // `CoverageBands` twice), and both used to run the full-log fetch —
    // 41,333 events each, competing for the link and the 5-connection pool.
    let build_lock = state.distribution_cache.builder_lock(&key);
    let _building = build_lock.lock().await;
    if let Some(hit) = state.distribution_cache.get(&key, version) {
        return Ok(Json((*hit).clone()));
    }

    let built = build_distribution(&state, &lang, &cutoffs, &projections)?;
    Ok(Json(
        (*state.distribution_cache.put(key, version, built)).clone(),
    ))
}

/// The cache key's `(user, lang)` prefix — every cutoff set for one user's
/// language sorts under it. Split out so `AppState::distribution_builds` can
/// count the family without knowing how cutoffs are encoded.
///
/// `\u{1f}` (unit separator) as the delimiter: it cannot occur in a Supabase
/// user id or a language subtag, so no pair of distinct inputs can collide on
/// one key — which for a per-user cache would be a data leak, not a bug.
pub(crate) fn distribution_key_prefix(user: &str, lang: &str) -> String {
    format!("{user}\u{1f}{lang}\u{1f}")
}

pub(super) fn distribution_key(
    user: &str,
    lang: &str,
    cutoffs: &[i64],
) -> String {
    let joined = cutoffs
        .iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(",");
    format!("{}{joined}", distribution_key_prefix(user, lang))
}

/// The instants to measure gains from: the client's own local midnights, or
/// rolling multiples when it names none.
fn gain_cutoffs(q: &DistributionQuery, now: i64) -> Result<Vec<i64>, ApiError> {
    match q.gains_from.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            let mut parsed: Vec<i64> = Vec::new();
            for part in raw.split(',') {
                let Ok(at) = part.trim().parse::<i64>() else {
                    return Err(ApiError::bad_request(format!(
                        "bad gainsFrom instant: {part}"
                    )));
                };
                // A future cutoff would report every word as "gained".
                parsed.push(at.min(now));
            }
            parsed.truncate(MAX_GAIN_WINDOWS);
            Ok(parsed)
        }
        // No timezone to work from: rolling multiples, the honest default.
        // These move every millisecond, so a caller relying on them (curl, an
        // older client) never hits the response cache. Real clients send
        // `gainsFrom` — stable local midnights — and do.
        _ => Ok(GAIN_WINDOWS_DAYS
            .iter()
            .map(|&d| now - d * 86_400_000)
            .collect()),
    }
}

/// Build the distribution response. Called only on a cache miss.
///
/// Not `async` any more, and that is the headline: this function used to fetch
/// the user's entire event log. Everything it needs now is the shared fold it
/// is handed, plus two static tables (frequency bands, supersenses).
fn build_distribution(
    state: &Arc<AppState>,
    lang: &str,
    cutoffs: &[i64],
    projections: &Arc<crate::deck_cache::Projections>,
) -> Result<DistributionResponse, ApiError> {
    let lang = lang.to_string();
    let analyzer = state
        .analyzers
        .get(&lang)
        .ok_or_else(|| ApiError::not_implemented("no analyzer"))?;
    let bands = crate::frequency::bands_for(&lang, analyzer.as_ref())
        .ok_or_else(|| {
            ApiError::not_implemented("no frequency list for this language")
        })?;

    // ONE read of the shared fold answers the chart, the summary AND every
    // gains window (SV-26).
    //
    // `bucket_standings` joins the two roads into Known — explicit vocab
    // evidence (`marked_known`, a mature Anki seed) and FSRS maturity — and
    // carries WHEN each lemma entered the bucket it is in. That last part is
    // what retired this endpoint's full-log fetch: "gained since T" used to
    // mean replaying the whole history at T, once per window, because current
    // state cannot answer a question about the past. An entry instant can.
    //
    // "Known" via maturity is Anki's line: every presentable sense at a
    // stability of at least 21 days (`MATURE_STABILITY_DAYS`), which under
    // FSRS-4.5 at 0.9 retention is exactly Anki's `interval >= 21d` — so an
    // imported Anki card counts as known at the same threshold a word earned
    // here does. Not retrievability: that is momentary (true right after any
    // exposure, false a day later) and answers the backlog's question, not
    // this chart's. The event log is untouched; this is a read-time projection
    // like every other Level-2 number.
    let standings =
        review::bucket_standings(&projections.deck, &projections.aggs);

    // ── Headline summary + the per-window gains row ──────────────────────
    //
    // A comparison per lemma per window, over data already in memory. Each
    // window counts ENTRIES, not membership: a word that settled into the word
    // box 200 days ago is still there, and reporting it as this week's
    // progress congratulates the user for standing still.
    let gains = cutoffs
        .iter()
        .map(|&from_ms| {
            let mut gain = WindowGain {
                from_ms,
                known: 0,
                word_box: 0,
                new: 0,
            };
            for standing in
                standings.values().filter(|s| s.entered_since(from_ms))
            {
                match standing.bucket {
                    Bucket::Known => gain.known += 1,
                    Bucket::WordBox => gain.word_box += 1,
                    Bucket::New => gain.new += 1,
                }
            }
            gain
        })
        .collect();

    let mut summary = WordsSummary {
        known: 0,
        word_box: 0,
        new: 0,
        tracked: standings.len() as u32,
        gains,
    };
    for standing in standings.values() {
        match standing.bucket {
            Bucket::Known => summary.known += 1,
            Bucket::WordBox => summary.word_box += 1,
            Bucket::New => summary.new += 1,
        }
    }

    let n = bands.band_count();
    let mut known = vec![0u32; n];
    let mut word_box = vec![0u32; n];
    let mut fresh = vec![0u32; n];
    let mut off = BandCoverage {
        band: 0,
        label: "off-list".into(),
        start_rank: 0,
        end_rank: 0,
        total: 0,
        known: 0,
        word_box: 0,
        new: 0,
        untracked: 0,
    };

    for (lemma, standing) in &standings {
        let slot = bands.band_of(lemma).map(|band| (band - 1) as usize);
        let (k, w, f) = match slot {
            Some(i) => (&mut known[i], &mut word_box[i], &mut fresh[i]),
            None => (&mut off.known, &mut off.word_box, &mut off.new),
        };
        match standing.bucket {
            Bucket::Known => *k += 1,
            Bucket::WordBox => *w += 1,
            Bucket::New => *f += 1,
        }
        if slot.is_none() {
            off.total += 1;
        }
    }

    let bands_out = (0..n)
        .map(|i| {
            let total = bands.band_sizes()[i];
            let seen = known[i] + word_box[i] + fresh[i];
            let start = (i * crate::frequency::BAND_SIZE) as u32;
            let end = ((i + 1) * crate::frequency::BAND_SIZE) as u32;
            BandCoverage {
                band: (i + 1) as u32,
                label: format!("{}–{}", start + 1, end),
                start_rank: start,
                end_rank: end,
                total,
                known: known[i],
                word_box: word_box[i],
                new: fresh[i],
                // Saturating: a lemma can be banded from an inflection the
                // user met but that the band list reached by another route,
                // so `seen` can momentarily exceed `total`.
                untracked: total.saturating_sub(seen),
            }
        })
        .collect();

    // Semantic domains over the SAME bucket map, so the two charts on the page
    // describe one vocabulary rather than two.
    let mut domains: std::collections::BTreeMap<&'static str, (u32, u32, u32)> =
        Default::default();
    if let Some(senses) = crate::supersense::supersenses_for(&lang) {
        for (lemma, standing) in &standings {
            let Some(domain) = senses.domain_of(lemma) else {
                continue;
            };
            let slot = domains.entry(domain).or_default();
            match standing.bucket {
                Bucket::Known => slot.0 += 1,
                Bucket::WordBox => slot.1 += 1,
                Bucket::New => slot.2 += 1,
            }
        }
    }
    let mut supersenses: Vec<DomainCoverage> = domains
        .into_iter()
        .map(|(domain, (known, word_box, new))| DomainCoverage {
            label: crate::supersense::pretty(domain),
            domain: domain.to_string(),
            known,
            word_box,
            new,
        })
        .collect();
    // Commonest first; ties on the domain name so the order is reproducible.
    supersenses.sort_by(|a, b| {
        (b.known + b.word_box + b.new)
            .cmp(&(a.known + a.word_box + a.new))
            .then_with(|| a.domain.cmp(&b.domain))
    });

    Ok(DistributionResponse {
        summary,
        bands: bands_out,
        off_list: off,
        supersenses,
    })
}
