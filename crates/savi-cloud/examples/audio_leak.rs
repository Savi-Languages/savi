//! SV-23 follow-up: does a card's own audio playback contaminate the
//! prediction for that same card's rating?
//!
//! `ReviewAudio` encounters are written when the reviewer plays the card word
//! aloud. They carry a wall-clock timestamp a few seconds BEFORE the rating, so
//! in the fold's timeline they sort ahead of it — moving the card's anchor to
//! "just now" and inflating retrievability for the very grade about to be
//! predicted. If that is happening, the confidently-wrong tail of the
//! calibration table should be made almost entirely of cards whose audio was
//! just played.
//!
//! ```sh
//! set -a && . crates/savi-cloud/.env && set +a
//! cargo run --release -p savi-cloud --features postgres --example audio_leak
//! ```

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use std::collections::HashMap;

    use savi_cloud::train::{dataset::Dataset, extract};
    use savi_core::analyzer::AnalyzerRegistry;
    use savi_core::encounter::EncounterContext;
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
    let lemma_of = |surface: &str| -> Option<String> {
        analyzer
            .as_ref()
            .and_then(|a| a.reportable_lemmas(surface).into_iter().next())
            .map(|t| t.lemma)
    };

    // lemma -> sorted ReviewAudio instants, so we can ask "was this card's
    // audio played in the N seconds before the rating?"
    let mut audio_by_lemma: HashMap<String, Vec<i64>> = HashMap::new();
    for e in &snap.encounters {
        if e.encounter_context != EncounterContext::ReviewAudio {
            continue;
        }
        if let Some(l) = lemma_of(&e.surface) {
            audio_by_lemma.entry(l).or_default().push(e.occurred_at_ms);
        }
    }
    for v in audio_by_lemma.values_mut() {
        v.sort_unstable();
    }
    println!(
        "{} review_audio encounters over {} lemmas\n",
        audio_by_lemma.values().map(|v| v.len()).sum::<usize>(),
        audio_by_lemma.len()
    );

    let dataset = Dataset::prepare(
        lang,
        snap.encounters,
        snap.reviews,
        analyzer.as_deref(),
    );
    let kept = dataset.kept_ids().clone();
    let obs: Vec<_> = dataset
        .observe(DepthWeights::ANCHORED)
        .into_iter()
        .filter(|o| kept.contains(&o.review_id))
        .collect();

    // How long before a rating does its own audio land?
    let mut gaps: Vec<i64> = Vec::new();
    for o in &obs {
        if let Some(times) = audio_by_lemma.get(&o.lemma) {
            if let Some(t) =
                times.iter().rev().find(|t| **t <= o.occurred_at_ms)
            {
                gaps.push(o.occurred_at_ms - t);
            }
        }
    }
    gaps.sort_unstable();
    if !gaps.is_empty() {
        let pick = |q: f64| {
            gaps[((gaps.len() - 1) as f64 * q) as usize] as f64 / 1000.0
        };
        println!(
            "seconds from a card's last audio play to its rating: p10 {:.1}  \
                 p50 {:.1}  p90 {:.1}",
            pick(0.10),
            pick(0.50),
            pick(0.90)
        );
        println!(
            "  within 5 min: {}   within 60 s: {}   of {} examples with any \
                 prior audio\n",
            gaps.iter().filter(|g| **g < 300_000).count(),
            gaps.iter().filter(|g| **g < 60_000).count(),
            gaps.len()
        );
    }

    // The question: split the calibration table by "was this card's audio
    // played within 5 minutes before the rating?"
    const WINDOW_MS: i64 = 300_000;
    let recent_audio = |lemma: &str, at: i64| -> bool {
        audio_by_lemma
            .get(lemma)
            .is_some_and(|ts| ts.iter().any(|t| *t <= at && at - t < WINDOW_MS))
    };

    println!("calibration split by recent audio playback (5-minute window)");
    println!(
        "{:<12} {:>26} {:>26}",
        "bucket", "AUDIO JUST PLAYED", "no recent audio"
    );
    println!(
        "{:<12} {:>26} {:>26}",
        "", "n   pred   obs", "n   pred   obs"
    );
    let mut tot = [(0usize, 0.0f64, 0usize); 2];
    for b in 0..10 {
        let lo = b as f64 / 10.0;
        let hi = (b + 1) as f64 / 10.0;
        let mut cell = [(0usize, 0.0f64, 0usize); 2];
        for o in &obs {
            let Some(r) = o.predicted_r else { continue };
            if r < lo || (r >= hi && b != 9) {
                continue;
            }
            let idx = usize::from(!recent_audio(&o.lemma, o.occurred_at_ms));
            cell[idx].0 += 1;
            cell[idx].1 += r;
            cell[idx].2 += usize::from(o.recalled);
            tot[idx].0 += 1;
            tot[idx].1 += r;
            tot[idx].2 += usize::from(o.recalled);
        }
        if cell[0].0 == 0 && cell[1].0 == 0 {
            continue;
        }
        let fmt = |c: (usize, f64, usize)| {
            if c.0 == 0 {
                "     -      -      -".to_string()
            } else {
                format!(
                    "{:>6} {:>6.3} {:>6.3}",
                    c.0,
                    c.1 / c.0 as f64,
                    c.2 as f64 / c.0 as f64
                )
            }
        };
        println!(
            "{:.1}–{:.1}      {:>26} {:>26}",
            lo,
            hi,
            fmt(cell[0]),
            fmt(cell[1])
        );
    }
    for (label, t) in [("AUDIO", tot[0]), ("no audio", tot[1])] {
        if t.0 > 0 {
            println!(
                "\n{label:<10} n={:<5} mean predicted {:.3}   observed {:.3}   \
                     gap {:+.3}",
                t.0,
                t.1 / t.0 as f64,
                t.2 as f64 / t.0 as f64,
                t.2 as f64 / t.0 as f64 - t.1 / t.0 as f64
            );
        }
    }
    Ok(())
}

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("build with --features postgres");
}
