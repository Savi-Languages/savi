//! SV-45: fit the encounter model against the real event log.
//!
//! ```sh
//! set -a && . crates/savi-cloud/.env && set +a cargo run -p savi-cloud
//! --features postgres --bin train-encounter-model -- --lang es
//!
//! # --lang <code> language to fit (default: es) # --user <id> restrict to one
//! user (default: the one with the most encounters) # --horizon <days> forecast
//! window (default: 14)
//! ```
//!
//! Read-only: SELECTs only, and it writes no file. It prints a report and the
//! JSON body a human may paste into
//! `crates/savi-core/data/encounter_model.json` after reading it — deliberately
//! not `--write`, because the horizon this can be fitted at is shorter than the
//! horizon the objective consumes, so adopting a fit is a judgement call rather
//! than a rubber stamp.

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("needs --features postgres");
}

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use savi_cloud::train::encounters;
    use savi_core::analyzer::AnalyzerRegistry;
    use sqlx::Row;
    use std::collections::HashMap;

    const DAY_MS: i64 = 86_400_000;

    let args: Vec<String> = std::env::args().collect();
    let flag = |name: &str| -> Option<String> {
        args.iter()
            .position(|a| a == name)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    let lang = flag("--lang").unwrap_or_else(|| "es".into());
    let horizon_days: f64 = flag("--horizon")
        .and_then(|s| s.parse().ok())
        .unwrap_or(14.0);

    let url = std::env::var("DATABASE_URL").map_err(|_| {
        anyhow::anyhow!(
            "DATABASE_URL is required (source crates/savi-cloud/.env)"
        )
    })?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;

    let user = match flag("--user") {
        Some(u) => u,
        None => sqlx::query(
            "SELECT user_id FROM token_encounters WHERE lang = $1
             GROUP BY 1 ORDER BY count(*) DESC LIMIT 1",
        )
        .bind(&lang)
        .fetch_one(&pool)
        .await?
        .get("user_id"),
    };

    // Watching only. Reviewer-authored rows are not passive exposure, and
    // implausible instants are dropped exactly as `Deck::fold` drops them —
    // the media-time-as-timestamp bug puts rows near the epoch, and a single
    // one stretches the observed window by decades.
    let rows = sqlx::query(
        "SELECT surface, occurred_at_ms FROM token_encounters
         WHERE user_id = $1 AND lang = $2
           AND encounter_context NOT IN \
            ('review_comprehension','review_production')
           AND occurred_at_ms >= $3
         ORDER BY occurred_at_ms",
    )
    .bind(&user)
    .bind(&lang)
    .bind(savi_core::review::EARLIEST_PLAUSIBLE_MS)
    .fetch_all(&pool)
    .await?;
    if rows.is_empty() {
        anyhow::bail!(
            "no {lang} encounters for user {}",
            &user[..8.min(user.len())]
        );
    }

    let registry = AnalyzerRegistry::default();
    let analyzer = registry
        .get(&lang)
        .ok_or_else(|| anyhow::anyhow!("no analyzer for language {lang:?}"))?;
    let mut cache: HashMap<String, Option<String>> = HashMap::new();
    let mut stream: Vec<(String, i64)> = Vec::with_capacity(rows.len());
    for r in &rows {
        let surface: String = r.get("surface");
        let at: i64 = r.get("occurred_at_ms");
        let lemma = cache
            .entry(surface.clone())
            .or_insert_with(|| {
                analyzer
                    .reportable_lemmas(&surface)
                    .into_iter()
                    .next()
                    .map(|t| t.lemma)
            })
            .clone();
        if let Some(l) = lemma {
            stream.push((l, at));
        }
    }
    let (first, last) = (stream[0].1, stream[stream.len() - 1].1);
    let span_days = (last - first) as f64 / DAY_MS as f64;
    println!(
        "user {} · {lang} · {} reportable lemma encounters over {span_days:.0} \
             days",
        &user[..8.min(user.len())],
        stream.len()
    );
    if span_days < horizon_days * 2.0 {
        println!(
            "\nWARNING: the log spans {span_days:.0} days and the horizon is \
             {horizon_days:.0}. \
             A cut leaves only {:.0} days of history to forecast FROM, which \
              is not enough \
             to trust. Shorten --horizon or wait for more log.",
            span_days - horizon_days
        );
    }

    // Zipf prior over the static list, the same one `WordValue` uses.
    let list_len = savi_core::frequency::len(&lang).unwrap_or(0) as f64;
    let harmonic: f64 = if list_len >= 1.0 {
        (1..=(list_len as usize)).map(|r| 1.0 / r as f64).sum()
    } else {
        0.0
    };
    let prior = |lemma: &str| -> f64 {
        if list_len < 1.0 {
            return 1.0 / 5000.0;
        }
        match savi_core::frequency::rank(&lang, lemma) {
            Some(r) => 1.0 / ((r as f64 + 1.0) * harmonic),
            None => 1.0 / (list_len * harmonic),
        }
    };

    let cut = last - (horizon_days * DAY_MS as f64) as i64;
    let obs = encounters::observations(
        &stream,
        cut,
        horizon_days,
        prior,
        savi_core::wordvalue::DEFAULT_PRIOR_STRENGTH,
    );
    let Some(fit) = encounters::fit(&obs) else {
        anyhow::bail!(
            "only {} observations — too few to fit (need 100)",
            obs.len()
        );
    };
    println!("{}", encounters::report(&fit, horizon_days));

    let current = savi_core::wordvalue::EncounterModel::default();
    println!(
        "  shipped: mean_scale {:.3}, dispersion {:.3}, passive_efficacy {:.3}",
        current.mean_scale, current.dispersion, current.passive_efficacy
    );
    println!(
        "\n  If adopting, the `model` block becomes:\n\
         \x20   \"meanScale\": {:.3},\n\
         \x20   \"dispersion\": {:.3},\n\
         \x20   \"passiveEfficacy\": {:.3}\n\
         \x20 and the provenance block must say which horizon it was fitted \
          at.\n\
         \x20 Nothing is written for you.",
        fit.mean_scale, fit.dispersion, current.passive_efficacy
    );
    Ok(())
}
