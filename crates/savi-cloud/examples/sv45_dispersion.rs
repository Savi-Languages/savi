//! SV-45: fit the encounter-count distribution on the real log, and check the
//! discount it implies is in the range the constant `trust = 0.15` stood for.
//! SELECT only.
//!
//! The skip branch of the objective asks "how much will this word be
//! reinforced if I do NOT review it". Using the MEAN expected encounters is a
//! Jensen error: reinforcement is not linear in count, and the count is
//! heavily zero-inflated. So model K ~ NegBinomial(mean = c·λ, dispersion r),
//! fit (c, r) by maximum likelihood, and take the expectation over K.
//!
//!   cargo run --release -p savi-cloud --features postgres --example sv45_dispersion

#[cfg(not(feature = "postgres"))]
fn main() {
    eprintln!("needs --features postgres");
}

#[cfg(feature = "postgres")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use savi_core::analyzer::AnalyzerRegistry;
    use savi_core::review::{
        apply_watch_exposure, retrievability, Deck, DepthWeights, Direction, LemmaCards, PairState,
        DESIRED_RETENTION,
    };
    use sqlx::Row;
    use std::collections::HashMap;

    const DAY_MS: i64 = 86_400_000;
    const H_DAYS: i64 = 14;

    // ---- lgamma (Lanczos), for the negative-binomial pmf ----------------
    fn lgamma(x: f64) -> f64 {
        const G: [f64; 9] = [
            0.999_999_999_999_809_93,
            676.520_368_121_885_1,
            -1259.139_216_722_402_8,
            771.323_428_777_653_1,
            -176.615_029_162_140_6,
            12.507_343_278_686_905,
            -0.138_571_095_265_720_12,
            9.984_369_578_019_572e-6,
            1.505_632_735_149_311_6e-7,
        ];
        if x < 0.5 {
            return (std::f64::consts::PI / (std::f64::consts::PI * x).sin()).ln() - lgamma(1.0 - x);
        }
        let x = x - 1.0;
        let mut a = G[0];
        let t = x + 7.5;
        for (i, g) in G.iter().enumerate().skip(1) {
            a += g / (x + i as f64);
        }
        0.5 * (2.0 * std::f64::consts::PI).ln() + (x + 0.5) * t.ln() - t + a.ln()
    }
    // P(K = k) for NegBinomial with mean mu and dispersion r (r -> inf = Poisson)
    fn nb_lpmf(k: f64, mu: f64, r: f64) -> f64 {
        let mu = mu.max(1e-12);
        lgamma(k + r) - lgamma(r) - lgamma(k + 1.0)
            + r * (r / (r + mu)).ln()
            + k * (mu / (r + mu)).ln()
    }

    // ---- data ------------------------------------------------------------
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
        "SELECT user_id FROM token_encounters WHERE lang='es' GROUP BY 1 ORDER BY count(*) DESC LIMIT 1",
    )
    .fetch_one(&pool).await?.get("user_id");

    let rows = sqlx::query(
        "SELECT surface, occurred_at_ms FROM token_encounters
         WHERE user_id=$1 AND lang='es'
           AND encounter_context NOT IN ('review_comprehension','review_production')
           AND occurred_at_ms >= 1577836800000
         ORDER BY occurred_at_ms",
    )
    .bind(&user).fetch_all(&pool).await?;

    let registry = AnalyzerRegistry::default();
    let analyzer = registry.get("es").ok_or_else(|| anyhow::anyhow!("no es analyzer"))?;
    let mut cache: HashMap<String, Option<String>> = HashMap::new();
    let mut stream: Vec<(String, i64)> = Vec::with_capacity(rows.len());
    for r in &rows {
        let surface: String = r.get("surface");
        let at: i64 = r.get("occurred_at_ms");
        let lemma = cache
            .entry(surface.clone())
            .or_insert_with(|| analyzer.reportable_lemmas(&surface).into_iter().next().map(|t| t.lemma))
            .clone();
        if let Some(l) = lemma {
            stream.push((l, at));
        }
    }
    let (first, last) = (stream[0].1, stream[stream.len() - 1].1);
    let cut = last - H_DAYS * DAY_MS;

    let list_len = savi_core::frequency::len("es").unwrap_or(5000) as f64;
    let harmonic: f64 = (1..=list_len as usize).map(|r| 1.0 / r as f64).sum();
    let q = |lemma: &str| -> f64 {
        match savi_core::frequency::rank("es", lemma) {
            Some(r) => 1.0 / ((r as f64 + 1.0) * harmonic),
            None => 1.0 / (list_len * harmonic),
        }
    };

    let mut before: HashMap<&str, u64> = HashMap::new();
    let mut after: HashMap<&str, u64> = HashMap::new();
    let mut n_before = 0u64;
    for (lemma, at) in &stream {
        if *at <= cut {
            *before.entry(lemma.as_str()).or_default() += 1;
            n_before += 1;
        } else {
            *after.entry(lemma.as_str()).or_default() += 1;
        }
    }
    let observed_days = (cut - first) as f64 / DAY_MS as f64;
    let vol = (n_before as f64 / observed_days) * H_DAYS as f64;
    let m = 10_000.0_f64;

    // (lambda, k) pairs — the fit's data.
    let mut pairs: Vec<(f64, f64)> = Vec::new();
    for (lemma, c) in before.iter() {
        let p_hat = (m * q(lemma) + *c as f64) / (m + n_before as f64);
        pairs.push((p_hat * vol, after.get(*lemma).copied().unwrap_or(0) as f64));
    }

    // MLE. For a scale on the mean, the score equation gives c = sum(k)/sum(lambda),
    // independent of r; then fit r by 1-D search.
    let c: f64 = pairs.iter().map(|(_, k)| k).sum::<f64>() / pairs.iter().map(|(l, _)| l).sum::<f64>();
    let ll = |r: f64| -> f64 {
        pairs.iter().map(|(l, k)| nb_lpmf(*k, c * l, r)).sum()
    };
    let (mut lo, mut hi) = (1e-3_f64, 100.0_f64);
    for _ in 0..200 {
        let a = lo + (hi - lo) / 3.0;
        let b = hi - (hi - lo) / 3.0;
        if ll(a) < ll(b) { lo = a } else { hi = b }
    }
    let r_hat = 0.5 * (lo + hi);
    println!("n = {} words, H = {H_DAYS}d", pairs.len());
    println!("fitted: mean scale c = {c:.3}, dispersion r = {r_hat:.3}");
    println!("   (r -> inf would be Poisson; r = {r_hat:.2} is heavy over-dispersion)");
    println!("   Poisson log-lik {:.0} vs NegBin {:.0}\n", ll(1e6), ll(r_hat));

    println!("== goodness of fit: P(zero encounters) ==");
    println!("{:>10} {:>7} {:>10} {:>10} {:>10}", "lambda", "words", "observed", "NegBin", "Poisson");
    for (lo_b, hi_b, label) in [
        (0.0_f64, 0.5_f64, "< 0.5"),
        (0.5, 2.0, "0.5 - 2"),
        (2.0, 10.0, "2 - 10"),
        (10.0, 50.0, "10 - 50"),
        (50.0, f64::INFINITY, "50+"),
    ] {
        let sel: Vec<_> = pairs.iter().filter(|(l, _)| *l >= lo_b && *l < hi_b).collect();
        if sel.is_empty() { continue }
        let obs = sel.iter().filter(|(_, k)| *k == 0.0).count() as f64 / sel.len() as f64;
        let nb: f64 = sel.iter().map(|(l, _)| nb_lpmf(0.0, c * l, r_hat).exp()).sum::<f64>() / sel.len() as f64;
        let po: f64 = sel.iter().map(|(l, _)| (-c * l).exp()).sum::<f64>() / sel.len() as f64;
        println!("{label:>10} {:>7} {:>9.0}% {:>9.0}% {:>9.0}%", sel.len(), 100.0*obs, 100.0*nb, 100.0*po);
    }

    // ---- the sanity check the founder asked for --------------------------
    // Take REAL candidate card states, and ask: what single `trust` scalar
    // reproduces the expectation over the fitted K?
    let revs = sqlx::query(
        "SELECT lemma, sense_key, gloss, direction, rating, occurred_at_ms, created_at_ms, id
         FROM review_events WHERE user_id=$1 AND lang='es' ORDER BY occurred_at_ms",
    ).bind(&user).fetch_all(&pool).await?;
    let reviews: Vec<savi_core::review::ReviewEvent> = revs.iter().map(|r| savi_core::review::ReviewEvent {
        id: r.get("id"), lang: "es".into(), lemma: r.get("lemma"), sense_key: r.get("sense_key"),
        gloss: r.get("gloss"),
        direction: if r.get::<String,_>("direction") == "production" { Direction::Production } else { Direction::Comprehension },
        rating: r.get::<i16,_>("rating") as u8, selection: None,
        occurred_at_ms: r.get("occurred_at_ms"), created_at_ms: r.get("created_at_ms"),
    }).collect();
    let encounters: Vec<savi_core::encounter::TokenEncounter> = stream.iter().enumerate().map(|(i,(l,at))| savi_core::encounter::TokenEncounter {
        id: format!("e{i}"), lang: "es".into(), surface: l.clone(), reading: None, pos: None,
        source: Some("watch:prod".into()), encounter_context: savi_core::encounter::EncounterContext::Bare,
        gloss: None, hover_dwell_ms: None, occurred_at_ms: *at, created_at_ms: *at,
    }).collect();
    let weights = DepthWeights::default();
    let deck = Deck::fold("es", &encounters, &reviews, weights, |e| Some(e.surface.clone()));
    let now = last;

    // Median (S, D) among real cards currently below the retention line.
    let mut cand: Vec<PairState> = Vec::new();
    for ((_, dir), cards) in deck.cards.iter() {
        if *dir != Direction::Comprehension { continue }
        for (_, st) in cards.presentable_senses(3) {
            if retrievability(st, now) < DESIRED_RETENTION { cand.push(*st) }
        }
    }
    cand.sort_by(|a, b| a.stability.partial_cmp(&b.stability).unwrap());
    let med = cand[cand.len() / 2];
    println!("\n{} real candidate cards; median S = {:.2} d, D = {:.1}", cand.len(), med.stability, med.difficulty);

    let h_ms = H_DAYS * DAY_MS;

    // The median candidate is the passive seed (S = 0.02 d), which is nearly
    // forgotten at ANY horizon — a check run only on it would describe a
    // degenerate corner. Run the same check across the states a card actually
    // passes through.
    let mut states: Vec<(String, PairState)> = vec![
        ("passive seed (median cand.)".into(), med),
    ];
    for (label, want) in [("reviewed once", 3.7_f64), ("reviewed 2-3x", 14.0), ("maturing", 40.0)] {
        if let Some(st) = cand.iter().min_by(|a, b| {
            (a.stability - want).abs().partial_cmp(&(b.stability - want).abs()).unwrap()
        }) {
            states.push((format!("{label} (S={:.1}d)", st.stability), *st));
        }
    }

    println!("\n== equivalent `trust`: the scalar reproducing E over the fitted K ==");
    println!("(1.00 = the fitted distribution says trust the mean FULLY; low = discount it)");
    print!("{:<32}", "card state");
    for lam in [0.5_f64, 1.0, 2.0, 5.0, 20.0, 100.0] {
        print!("{:>9}", format!("λ={lam:.1}"));
    }
    println!();

    for (label, st) in &states {
        let r_after = |k: usize| -> f64 {
            if k == 0 {
                return retrievability(st, now + h_ms);
            }
            let mut d = Deck::default();
            let mut lc = LemmaCards::default();
            lc.senses.insert(String::new(), *st);
            d.cards.insert((String::from("x"), Direction::Comprehension), lc);
            for j in 1..=k {
                apply_watch_exposure(&mut d, "x", now + h_ms * j as i64 / (k as i64 + 1), &weights);
            }
            retrievability(
                &d.cards[&(String::from("x"), Direction::Comprehension)].senses[""],
                now + h_ms,
            )
        };
        let table: Vec<f64> = (0..=60).map(r_after).collect();
        let r_at = |x: f64| -> f64 {
            let x = x.clamp(0.0, 60.0);
            let i = x.floor() as usize;
            if i >= 60 {
                return table[60];
            }
            table[i] + (x - i as f64) * (table[i + 1] - table[i])
        };
        print!("{label:<32}");
        for lam in [0.5_f64, 1.0, 2.0, 5.0, 20.0, 100.0] {
            let mu = c * lam;
            let (mut e, mut mass) = (0.0, 0.0);
            for k in 0..=60usize {
                let pk = nb_lpmf(k as f64, mu, r_hat).exp();
                e += pk * table[k];
                mass += pk;
            }
            e /= mass.max(1e-12);
            let (mut a, mut b) = (0.0_f64, 1.0_f64);
            for _ in 0..80 {
                let mid = 0.5 * (a + b);
                if r_at(mid * lam) < e { a = mid } else { b = mid }
            }
            let t = 0.5 * (a + b);
            print!("{:>9}", if t > 0.995 { ">1.0".to_string() } else { format!("{t:.2}") });
        }
        println!();
    }
    println!("\nA scalar `trust` would have to be ONE number in this whole table.");
    Ok(())
}
