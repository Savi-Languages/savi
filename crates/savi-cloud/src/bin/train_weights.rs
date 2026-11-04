//! SV-23: fit the review depth weights against our own review outcomes.
//!
//! ```sh
//! # against the real Postgres (read-only)
//! set -a && . crates/savi-cloud/.env && set +a
//! cargo run -p savi-cloud --features postgres --bin train-weights -- --lang es
//!
//! # options # --lang <code> language to fit (default: es) # --user <id>
//! restrict to one user (default: all who have reviews) # --seq <n> pin the
//! snapshot bound (default: current max seq) # --seed <n> optimizer seed
//! (default: 20260731) # --json <path> also write the machine-readable report #
//! --force fit even if the anchored model loses to the base rate # (diagnostic
//! only — a halted run never adopts) # --write apply `recommended` to
//! crates/savi-core/data/depth_weights.json
//! ```
//!
//! Never writes to Postgres. `--write` touches exactly one local file, and only
//! when every gate in `train::run` passed — the report always prints first, so
//! a human sees the evidence before the numbers move.

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use savi_cloud::train::{self, dataset::Dataset, select::SearchBudget};
    use savi_core::analyzer::AnalyzerRegistry;

    let args: Vec<String> = std::env::args().collect();
    let flag = |name: &str| -> Option<String> {
        args.iter()
            .position(|a| a == name)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    let lang = flag("--lang").unwrap_or_else(|| "es".into());
    let user = flag("--user");
    let seed: u64 = flag("--seed")
        .and_then(|s| s.parse().ok())
        .unwrap_or(20_260_731);
    let json_out = flag("--json");
    let write = args.iter().any(|a| a == "--write");
    let force = args.iter().any(|a| a == "--force");

    let url = std::env::var("DATABASE_URL").map_err(|_| {
        anyhow::anyhow!(
            "DATABASE_URL is required (source crates/savi-cloud/.env)"
        )
    })?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;

    let seq = match flag("--seq").and_then(|s| s.parse::<i64>().ok()) {
        Some(s) => s,
        None => train::extract::latest_seq(&pool).await?,
    };

    // Scope honesty: "global weights" is a claim about who the data came from.
    let reviewers = train::extract::reviewers(&pool, &lang).await?;
    println!("reviewers with {lang} history:");
    for (id, n) in &reviewers {
        println!("  {}… {n} ratings", &id[..id.len().min(8)]);
    }
    if reviewers.len() == 1 && user.is_none() {
        println!(
            "  NOTE: one reviewer only — a fit from this data is that user's \
             weights, \
             not a population fit."
        );
    }

    // Preflight: the trainer reads `review_events.selection` (SV-23), which
    // arrives with migration 0018. Migrations run at cloud STARTUP, not from
    // this read-only tool, so a branch can be ahead of the database. Say that
    // plainly rather than surfacing a bare "column does not exist".
    let has_selection: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_name = 'review_events' AND column_name = \
                         'selection')",
    )
    .fetch_one(&pool)
    .await?;
    if !has_selection {
        anyhow::bail!(
            "review_events.selection is missing — migration \
             0018_review_selection.sql \
             has not been applied to this database.\n\
             Migrations run when the cloud starts, so either deploy, or run it \
              once \
             against this database:\n    \
             set -a && . crates/savi-cloud/.env && set +a \\\n    \
             && cargo run -p savi-cloud --features postgres"
        );
    }

    println!("\nloading snapshot at seq <= {seq} …");
    let snap = train::extract::load(&pool, &lang, user.as_deref(), seq).await?;
    println!(
        "  {} encounters, {} reviews",
        snap.encounters.len(),
        snap.reviews.len()
    );

    let registry = AnalyzerRegistry::new();
    let analyzer = registry.get(&lang);
    if analyzer.is_none() {
        anyhow::bail!(
            "no analyzer for lang={lang}; cannot lemmatize the \
             encounter stream"
        );
    }
    println!("preparing dataset (lemmatizing once) …");
    let dataset = Dataset::prepare(
        &lang,
        snap.encounters,
        snap.reviews,
        analyzer.as_deref(),
    );

    let budget = SearchBudget {
        seed,
        ..Default::default()
    };
    println!("fitting …\n");
    let report = train::run(&dataset, &lang, Some(seq), budget, force);
    println!("{}", report.render());

    if let Some(path) = json_out {
        std::fs::write(&path, serde_json::to_string_pretty(&report)?)?;
        println!("report written to {path}");
    }

    if write {
        if !report.adopt {
            println!(
                "\n--write ignored: no fit cleared the gates, so there is \
                 nothing to apply."
            );
        } else {
            let path = concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../savi-core/data/depth_weights.json"
            );
            let file = serde_json::json!({
                "_comment": "The ACTIVE depth weights \
                 (savi_core::review::DepthWeights). \
                             Produced by `cargo run -p savi-cloud --bin \
                              train-weights` (SV-23) \
                             and committed by a human after reading the \
                              report. Parameters the \
                             fit could not identify keep their \
                              DepthWeights::ANCHORED value. \
                             Omitted fields fall back to ANCHORED.",
                "weights": report.recommended,
                "provenance": {
                    "source": "fitted",
                    "lang": report.lang,
                    "snapshotSeq": report.snapshot_seq,
                    "reviewsInLog": report.reviews_in_log,
                    "examples": report.examples,
                    "exclusions": report.exclusions,
                    "freed": report.selection.as_ref().map(|s| s.freed()),
                    "pinned": report.selection.as_ref().map(|s| s.pinned()),
                    "logLoss": {
                        "baseRate": report.base_rate.log_loss,
                        "anchored": report.anchored.log_loss,
                        "fitted": report.fitted.log_loss,
                        "cvAnchored": report
                            .cv
                            .as_ref()
                            .map(|c| c.anchored.log_loss),
                        "cvFitted": report
                            .cv
                            .as_ref()
                            .map(|c| c.fitted.log_loss),
                        "cvImprovementSe": report.cv.as_ref().map(|c| c.z),
                    },
                },
            });
            std::fs::write(
                path,
                format!("{}\n", serde_json::to_string_pretty(&file)?),
            )?;
            println!("\nwrote {path}\n  → review the diff, then commit it.");
        }
    } else if report.adopt {
        println!("\nRe-run with --write to apply the recommended vector.");
    }

    Ok(())
}

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("build with --features postgres");
}
