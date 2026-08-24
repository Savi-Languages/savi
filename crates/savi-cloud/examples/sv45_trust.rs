//! SV-45: measure `trust` — the passive-reinforcement counterfactual — on the
//! REAL log. SELECT only.
//!
//! `trust` is how much the scheduler should believe its own prediction that a
//! word will be reinforced by future watching without a review. That is a pure
//! forecasting question about observed data: predict each word's encounters in
//! the next H days from its history, then look at what actually arrived.
//!
//!   cargo run --release -p savi-cloud --features postgres --example sv45_trust

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("needs --features postgres");
}

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use savi_core::analyzer::AnalyzerRegistry;
    use sqlx::Row;
    use std::collections::HashMap;

    const DAY_MS: i64 = 86_400_000;

    let url = match std::env::var("DATABASE_URL") {
        Ok(u) => u,
        Err(_) => {
            let text = std::fs::read_to_string("crates/savi-cloud/.env")
                .or_else(|_| std::fs::read_to_string("../savi/crates/savi-cloud/.env"))?;
            text.lines()
                .find_map(|l| l.trim().strip_prefix("DATABASE_URL="))
                .map(|v| v.trim().trim_matches('"').trim_matches('\'').to_string())
                .ok_or_else(|| anyhow::anyhow!("DATABASE_URL not found"))?
        }
    };
    let pool = sqlx::postgres::PgPoolOptions::new().max_connections(2).connect(&url).await?;

    let user: String = sqlx::query(
        "SELECT user_id FROM token_encounters WHERE lang='es'
         GROUP BY 1 ORDER BY count(*) DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await?
    .get("user_id");

    // Bare/glossed encounters only — reviewer-authored rows are not watching.
    let rows = sqlx::query(
        "SELECT surface, occurred_at_ms FROM token_encounters
         WHERE user_id=$1 AND lang='es'
           AND encounter_context NOT IN ('review_comprehension','review_production')
           AND occurred_at_ms >= 1577836800000
         ORDER BY occurred_at_ms",
    )
    .bind(&user)
    .fetch_all(&pool)
    .await?;
    println!("user {} — {} plausible es watching encounters", &user[..8], rows.len());
    {
        let d = sqlx::query(
            "SELECT count(*) total,
                    count(*) FILTER (WHERE occurred_at_ms < 1577836800000) implausible,
                    max(occurred_at_ms) mx
             FROM token_encounters WHERE user_id=$1 AND lang='es'
               AND encounter_context NOT IN ('review_comprehension','review_production')",
        )
        .bind(&user)
        .fetch_one(&pool)
        .await?;
        println!(
            "  ({} of {} rows have pre-2020 instants and are dropped, as Deck::fold drops them; newest {:.1} days ahead of now)",
            d.get::<i64, _>("implausible"),
            d.get::<i64, _>("total"),
            (d.get::<i64, _>("mx") - savi_core::event::now_ms()) as f64 / 86_400_000.0
        );
    }

    let registry = AnalyzerRegistry::default();
    let analyzer = registry.get("es").ok_or_else(|| anyhow::anyhow!("no es analyzer"))?;

    // Lemmatize once, caching by surface (the same surface recurs constantly).
    let mut cache: HashMap<String, Option<String>> = HashMap::new();
    let mut stream: Vec<(String, i64)> = Vec::with_capacity(rows.len());
    for r in &rows {
        let surface: String = r.get("surface");
        let at: i64 = r.get("occurred_at_ms");
        let lemma = cache
            .entry(surface.clone())
            .or_insert_with(|| {
                analyzer.reportable_lemmas(&surface).into_iter().next().map(|t| t.lemma)
            })
            .clone();
        if let Some(l) = lemma {
            stream.push((l, at));
        }
    }
    let (first, last) = (stream[0].1, stream[stream.len() - 1].1);
    println!(
        "{} reportable lemma encounters spanning {:.0} days\n",
        stream.len(),
        (last - first) as f64 / DAY_MS as f64
    );

    // Zipf prior from the static list, normalised over its length.
    let list_len = savi_core::frequency::len("es").unwrap_or(5000) as f64;
    let harmonic: f64 = (1..=list_len as usize).map(|r| 1.0 / r as f64).sum();
    let q = |lemma: &str| -> f64 {
        match savi_core::frequency::rank("es", lemma) {
            Some(r) => 1.0 / ((r as f64 + 1.0) * harmonic),
            None => 1.0 / (list_len * harmonic),
        }
    };

    println!("{:>4} {:>5} {:>7} {:>9} {:>9} {:>10} {:>10}",
        "H(d)", "m", "words", "predicted", "actual", "TRUST", "TRUST*");
    println!("{:>4} {:>5} {:>7} {:>9} {:>9} {:>10} {:>10}",
        "", "", "", "", "", "(vol known)", "(blind)");

    for horizon_days in [14_i64, 30] {
        for m in [1_000.0_f64, 10_000.0] {
            // Cut so both windows are non-trivial: predict the LAST H days
            // from everything before them.
            let cut = last - horizon_days * DAY_MS;
            if cut <= first {
                continue;
            }
            let mut before: HashMap<&str, u64> = HashMap::new();
            let mut after: HashMap<&str, u64> = HashMap::new();
            let (mut n_before, mut n_after) = (0u64, 0u64);
            for (lemma, at) in &stream {
                if *at <= cut {
                    *before.entry(lemma.as_str()).or_default() += 1;
                    n_before += 1;
                } else {
                    *after.entry(lemma.as_str()).or_default() += 1;
                    n_after += 1;
                }
            }
            let observed_days = (cut - first) as f64 / DAY_MS as f64;

            // Every word the scheduler could have picked at the cut.
            let (mut pred_vol, mut pred_blind, mut act) = (0.0_f64, 0.0_f64, 0.0_f64);
            let mut words = 0usize;
            for (lemma, c) in before.iter() {
                let p_hat = (m * q(lemma) + *c as f64) / (m + n_before as f64);
                // (a) volume known: how well is the COMPOSITION predicted?
                pred_vol += p_hat * n_after as f64;
                // (b) blind: the scheduler does not know future volume either,
                //     so it extrapolates the observed token rate.
                pred_blind += p_hat * (n_before as f64 / observed_days) * horizon_days as f64;
                act += after.get(*lemma).copied().unwrap_or(0) as f64;
                words += 1;
            }
            println!(
                "{horizon_days:>4} {:>5} {words:>7} {pred_vol:>9.0} {act:>9.0} {:>10.2} {:>10.2}",
                format!("{:.0}k", m / 1000.0),
                act / pred_vol.max(1e-9),
                act / pred_blind.max(1e-9)
            );
        }
    }

    // Aggregate ratios are dominated by the handful of very frequent words.
    // The scheduler makes a PER-CARD decision, so what matters is whether the
    // word it is about to skip actually gets reinforced — and for a word
    // expected ~1 time, the mean badly overstates that, because the outcome is
    // Poisson and its most likely value is zero.
    println!("\n== per-word reliability, stratified by PREDICTED encounters (H=14d, m=10k) ==");
    let horizon_days = 14_i64;
    let m = 10_000.0_f64;
    let cut = last - horizon_days * DAY_MS;
    let mut before: HashMap<&str, u64> = HashMap::new();
    let mut after: HashMap<&str, u64> = HashMap::new();
    let (mut n_before, mut n_after) = (0u64, 0u64);
    for (lemma, at) in &stream {
        if *at <= cut {
            *before.entry(lemma.as_str()).or_default() += 1;
            n_before += 1;
        } else {
            *after.entry(lemma.as_str()).or_default() += 1;
            n_after += 1;
        }
    }
    let observed_days = (cut - first) as f64 / DAY_MS as f64;
    let vol = (n_before as f64 / observed_days) * horizon_days as f64;
    let _ = n_after;

    let buckets: [(f64, f64, &str); 5] = [
        (0.0, 0.5, "< 0.5"),
        (0.5, 2.0, "0.5 - 2"),
        (2.0, 10.0, "2 - 10"),
        (10.0, 50.0, "10 - 50"),
        (50.0, f64::INFINITY, "50+"),
    ];
    println!(
        "{:>10} {:>7} {:>10} {:>9} {:>12} {:>14}",
        "predicted", "words", "pred.tot", "act.tot", "ratio(TRUST)", "got NOTHING"
    );
    for (lo, hi, label) in buckets {
        let (mut w, mut p, mut a, mut zero) = (0usize, 0.0_f64, 0.0_f64, 0usize);
        for (lemma, c) in before.iter() {
            let p_hat = (m * q(lemma) + *c as f64) / (m + n_before as f64);
            let pred = p_hat * vol;
            if pred < lo || pred >= hi {
                continue;
            }
            let actual = after.get(*lemma).copied().unwrap_or(0) as f64;
            w += 1;
            p += pred;
            a += actual;
            if actual == 0.0 {
                zero += 1;
            }
        }
        if w == 0 {
            continue;
        }
        println!(
            "{label:>10} {w:>7} {p:>10.0} {a:>9.0} {:>12.2} {:>13.0}%",
            a / p.max(1e-9),
            100.0 * zero as f64 / w as f64
        );
    }

    println!("\nTRUST (vol known) = composition accuracy: given the tokens that DID arrive,");
    println!("                    were they the words we predicted?");
    println!("TRUST* (blind)    = what the scheduler actually faces: it must also guess");
    println!("                    HOW MUCH the user will watch. This is the operative number.");
    println!("'got NOTHING'     = share of words in the band that received ZERO encounters.");
    println!("                    A word the model expects to be maintained, and is not.");
    Ok(())
}
