//! What the ES analyzer's first use actually costs.
//!
//! SV-26 suspected this was seconds: the first delta fold after a restart took
//! 11.9s against 1.5-1.8s for later ones with the same query shape, and the
//! 497k-line `data/lemmatization-es.txt` — `include_str!`'d and parsed into
//! hashmaps, with a second pass for ambiguity resolution, on first use in every
//! process — was the obvious suspect. Precomputing it at build time was queued
//! as work.
//!
//! It is ~100ms, in BOTH profiles. So the restart gap is somewhere else (a cold
//! connection pool handshaking TLS to the Supabase pooler is the next
//! candidate), and precomputing this table would buy a tenth of a second at the
//! cost of a build script, a binary format and a version-skew failure mode.
//!
//! Kept as an example rather than a test because it measures rather than
//! asserts — a timing threshold in CI is a flake, and the number is only
//! meaningful next to the thing it is being compared against.
//!
//! `cargo run --release -p savi-core --example table_build`
fn main() {
    let registry = savi_core::analyzer::AnalyzerRegistry::new();
    let analyzer = registry.get("es").expect("es analyzer");

    // The first call pays for the whole table: the 497k-line parse, the
    // ambiguity second pass, AND the frequency table `disambiguate` consults.
    let first = std::time::Instant::now();
    let tokens = analyzer.reportable_lemmas("Yo no sabía nada de eso");
    let first = first.elapsed();

    let warm = std::time::Instant::now();
    for _ in 0..1_000 {
        std::hint::black_box(
            analyzer.reportable_lemmas("Yo no sabía nada de eso"),
        );
    }
    let warm = warm.elapsed();

    println!(
        "first call (builds the table): {first:?}  [{} tokens]",
        tokens.len()
    );
    println!("next 1,000 calls:              {warm:?}");
    println!("→ table build ≈ {:?}", first.saturating_sub(warm / 1_000));
}
