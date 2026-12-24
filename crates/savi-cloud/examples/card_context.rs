//! After SV-40's per-view rotation: can each card still show a REAL sentence?
//!
//! A card shows a line only if some entry in its rotation carries a source the
//! client can resolve (`episode:…` / `watch:…`). The fold keeps at most
//! `MAX_LINES_PER_FORM` refs per surface, newest first, and does not care
//! whether a source addresses a line — so a run of `ambient:<app>` encounters
//! of the same form can evict every line that form had. This counts the cards
//! that lost one, against the log that still contains it.
//!
//! ```sh
//! set -a && . crates/savi-cloud/.env && set +a cargo run --release -p
//! savi-cloud --features postgres --example card_context -- fondo
//! ```

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use std::collections::{HashMap, HashSet};

    use savi_cloud::train::extract;
    use savi_core::analyzer::AnalyzerRegistry;
    use savi_core::review::{Deck, DepthWeights};

    /// What the CLIENT can resolve — mirrors `parseLineRef` in
    /// packages/ui/src/lib/encounterLine.ts. Local to this diagnostic: the fold
    /// deliberately treats `source` as opaque (SV-40 put the choice on the
    /// client), so savi-core has no such predicate to borrow.
    fn addresses_a_line(source: Option<&str>) -> bool {
        source.is_some_and(|s| {
            s.starts_with("episode:") || s.starts_with("watch:")
        })
    }

    let lang = "es";
    let focus = std::env::args().nth(1);

    let url = std::env::var("DATABASE_URL")?;
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await?;
    let seq = extract::latest_seq(&pool).await?;
    let snap = extract::load(&pool, lang, None, seq).await?;
    println!(
        "snapshot seq={seq} encounters={} reviews={}",
        snap.encounters.len(),
        snap.reviews.len()
    );

    let registry = AnalyzerRegistry::new();
    let analyzer = registry.get(lang);
    let lemma_of = |surface: &str| -> Option<String> {
        analyzer
            .as_ref()
            .and_then(|a| a.reportable_lemmas(surface).into_iter().next())
            .map(|t| t.lemma)
    };
    let deck = Deck::fold(
        lang,
        &snap.encounters,
        &snap.reviews,
        DepthWeights::default(),
        |e| lemma_of(&e.surface),
    );

    // Ground truth: which lemmas the RAW log can show a sentence for. If the
    // rotation has none but this does, the fold dropped it.
    let mut in_log: HashSet<String> = HashSet::new();
    let mut log_lines: HashMap<String, usize> = HashMap::new();
    for e in &snap.encounters {
        if !addresses_a_line(e.source.as_deref()) {
            continue;
        }
        if let Some(l) = lemma_of(&e.surface) {
            *log_lines.entry(l.clone()).or_default() += 1;
            in_log.insert(l);
        }
    }

    let mut carded: Vec<&String> = deck.cards.keys().map(|(l, _)| l).collect();
    carded.sort();
    carded.dedup();

    let (mut playable, mut none_but_recoverable, mut none_at_all) =
        (0usize, 0usize, 0usize);
    let mut worst: Vec<(usize, &String)> = Vec::new();
    for lemma in &carded {
        let refs = deck
            .encountered_as
            .get(*lemma)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let usable = refs
            .iter()
            .filter(|r| addresses_a_line(r.source.as_deref()))
            .count();
        if usable > 0 {
            playable += 1;
        } else if in_log.contains(*lemma) {
            // The card shows no sentence, and the log holds one it could have.
            none_but_recoverable += 1;
            worst.push((log_lines[*lemma], lemma));
        } else {
            none_at_all += 1; // ambient-only word: nothing to show, correctly
        }
    }
    worst.sort_by(|a, b| b.0.cmp(&a.0));

    println!("\ncards: {}", carded.len());
    println!("  rotation has a line              {playable:>6}");
    println!(
        "  NO line, but the log has one     {none_but_recoverable:>6}   <- \
         evicted"
    );
    println!("  NO line anywhere (ambient-only)  {none_at_all:>6}");
    println!("\nworst evictions (lines in log, lemma):");
    for (n, lemma) in worst.iter().take(15) {
        println!("  {n:>3}  {lemma}");
    }

    if let Some(lemma) = focus {
        println!("\n── {lemma} ──");
        match deck.encountered_as.get(&lemma) {
            None => println!("  no refs"),
            Some(rs) => {
                for (i, r) in rs.iter().enumerate() {
                    println!(
                        "  [{i}] surface={:<14} line={:<5} at={} source={:?}",
                        r.surface,
                        addresses_a_line(r.source.as_deref()),
                        r.at_ms,
                        r.source
                    );
                }
            }
        }
        let mut rows: Vec<(&str, i64, Option<&String>)> = snap
            .encounters
            .iter()
            .filter(|e| lemma_of(&e.surface).as_deref() == Some(lemma.as_str()))
            .map(|e| (e.surface.as_str(), e.occurred_at_ms, e.source.as_ref()))
            .collect();
        rows.sort_by_key(|r| r.1);
        println!("  raw encounters: {}", rows.len());
        for (surface, at, source) in &rows {
            println!("    {at}  {surface:<14} {source:?}");
        }
    }

    Ok(())
}

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("build with --features postgres");
}
