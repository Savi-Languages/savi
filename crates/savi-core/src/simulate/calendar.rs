use super::EpisodeCorpus;

/// Per-day session sizes from a fractional daily rate: 12.5/day alternates
/// 12 and 13 via a carry accumulator, deterministically.
pub(super) fn session_sizes(reviews_per_day: f64, days: u32) -> Vec<usize> {
    let rate = reviews_per_day.max(0.0);
    let mut acc = 0.0f64;
    let mut out = Vec::with_capacity(days as usize);
    for _ in 0..days {
        acc += rate;
        let n = acc.floor();
        out.push(n as usize);
        acc -= n;
    }
    out
}

/// Watch day per episode: viewing proceeds at `view_minutes_per_day` of
/// runtime through the season in order, and a whole episode is attributed to
/// the day its cumulative runtime finishes — so an episode longer than the
/// daily budget lands days later, and `sim_days` comes out as
/// `ceil(total_runtime / budget)`.
pub(super) fn watch_days(
    episodes: &[EpisodeCorpus],
    view_minutes_per_day: f64,
) -> Vec<u32> {
    let budget = view_minutes_per_day.max(1e-9);
    let mut cumulative = 0.0f64;
    episodes
        .iter()
        .map(|e| {
            cumulative += e.runtime_minutes.max(0.0);
            ((cumulative / budget).ceil() as u32).saturating_sub(1)
        })
        .collect()
}
