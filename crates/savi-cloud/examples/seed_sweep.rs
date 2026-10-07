//! SV-23: is the fitted seed a real optimum, or an artifact of the bound?
//!
//! The forced fit drove `passive_seed_stability` to 0.010 — the floor of the
//! range chosen when the parameter was added. A parameter resting on its bound
//! is not an estimate; it means the search wanted to keep going. Sweeping the
//! value directly says whether an interior optimum exists and where.
//!
//! Scored on FIRST ratings only, which is the population the seed governs at
//! all (a repeat rating discards it — `apply_review` overwrites stability on
//! the first grade).
//!
//! ```sh
//! cargo run --release -p savi-cloud --features postgres --example seed_sweep
//! ```

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use std::collections::HashSet;

    use savi_cloud::train::{dataset::Dataset, extract, loss};
    use savi_core::analyzer::AnalyzerRegistry;
    use savi_core::review::DepthWeights;

    let lang = "es";
    let url = std::env::var("DATABASE_URL")?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let seq = extract::latest_seq(&pool).await?;
    let snap = extract::load(&pool, lang, None, seq).await?;
    let registry = AnalyzerRegistry::new();
    let analyzer = registry.get(lang);
    let ds = Dataset::prepare(
        lang,
        snap.encounters,
        snap.reviews,
        analyzer.as_deref(),
    );

    let firsts: HashSet<String> = ds
        .examples()
        .iter()
        .filter(|e| e.prior_reviews == 0)
        .map(|e| e.review_id.clone())
        .collect();

    println!("{} first ratings\n", firsts.len());
    println!(
        "{:>9} {:>10} {:>10} {:>10} {:>10}",
        "seed", "logloss", "meanPred", "observed", "all600"
    );

    let mut best = (f64::INFINITY, 0.0f64);
    for seed in [
        0.001, 0.003, 0.005, 0.0075, 0.01, 0.02, 0.03, 0.05, 0.075, 0.1, 0.15,
        0.2, 0.3, 0.4872, 0.75, 1.0,
    ] {
        let mut w = DepthWeights::ANCHORED;
        w.passive_seed_stability = seed;
        let obs = ds.observe(w);
        let first: Vec<(f64, bool)> = obs
            .iter()
            .filter(|o| firsts.contains(&o.review_id))
            .filter_map(|o| o.predicted_r.map(|r| (r, o.recalled)))
            .collect();
        let all: Vec<(f64, bool)> = obs
            .iter()
            .filter(|o| ds.kept_ids().contains(&o.review_id))
            .filter_map(|o| o.predicted_r.map(|r| (r, o.recalled)))
            .collect();
        let s = loss::evaluate(&first);
        if s.log_loss < best.0 {
            best = (s.log_loss, seed);
        }
        println!(
            "{seed:>9.4} {:>10.4} {:>10.3} {:>10.3} {:>10.4}",
            s.log_loss,
            s.mean_prediction,
            s.observed_rate,
            loss::evaluate(&all).log_loss
        );
    }
    let base = {
        let obs = ds.observe(DepthWeights::ANCHORED);
        let first: Vec<(f64, bool)> = obs
            .iter()
            .filter(|o| firsts.contains(&o.review_id))
            .filter_map(|o| o.predicted_r.map(|r| (r, o.recalled)))
            .collect();
        loss::base_rate_loss(&first).log_loss
    };
    println!("\nbest seed {:.4} at {:.4} nats", best.1, best.0);
    println!("first-rating base-rate floor: {base:.4} nats");
    Ok(())
}

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("build with --features postgres");
}
