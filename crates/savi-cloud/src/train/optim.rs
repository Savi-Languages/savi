//! SV-23: derivative-free minimization over a handful of bounded parameters.
//!
//! # Why not gradient descent
//!
//! The obvious method is finite-difference gradient descent: nudge θᵢ by ε,
//! re-run the forward pass, and read ∂L/∂θᵢ off the ratio. Two things rule it
//! out here.
//!
//! 1. **Cost.** One forward pass is a full replay of the event log. A central
//!    -difference gradient costs 2d passes *per step*, and gradient descent
//!    wants hundreds of steps.
//! 2. **The objective is not smooth at fine scales.** The bare-encounter
//!    anchor update truncates to integer milliseconds
//!    (`anchor_ms += ((at_ms - anchor_ms) as f64 * r) as i64`). At small ε the
//!    truncation swallows the perturbation entirely and the measured gradient
//!    is exactly 0.0 — or, near a truncation boundary, an enormous spike. The
//!    loss is a step function under a microscope.
//!
//! So: no gradients at all. Sample the space, then crawl downhill by comparing
//! function values only.

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};

/// Reflection / expansion / contraction / shrink coefficients — the standard
/// Nelder & Mead (1965) values.
const ALPHA: f64 = 1.0;
const GAMMA: f64 = 2.0;
const RHO: f64 = 0.5;
const SIGMA: f64 = 0.5;

#[derive(Debug, Clone)]
pub struct Fit {
    pub x: Vec<f64>,
    pub loss: f64,
    pub evaluations: usize,
}

/// Keep a point inside the box. Nelder–Mead's reflections happily walk out of
/// bounds; projecting back is the simplest repair that preserves the method's
/// comparisons (an out-of-bounds point is evaluated at its projection, so it
/// can never look better than the boundary it violates).
fn clamp_to(x: &mut [f64], bounds: &[(f64, f64)]) {
    for (v, (lo, hi)) in x.iter_mut().zip(bounds.iter()) {
        *v = v.clamp(*lo, *hi);
    }
}

/// Stage 1 — **random search**. Sample `samples` points uniformly in the box,
/// evaluate each, return the best `keep` sorted by loss.
///
/// Its job is not to find the optimum; it is to find good *neighbourhoods*.
/// Nelder–Mead is a local method and will faithfully descend into whatever
/// basin it starts in, so on a non-convex surface the single most valuable
/// thing you can do is start it in several different places.
pub fn random_search(
    f: &mut impl FnMut(&[f64]) -> f64,
    bounds: &[(f64, f64)],
    samples: usize,
    keep: usize,
    seed: u64,
) -> Vec<Fit> {
    let mut rng = StdRng::seed_from_u64(seed);
    let mut scored: Vec<Fit> = Vec::with_capacity(samples);
    for _ in 0..samples {
        let x: Vec<f64> = bounds
            .iter()
            .map(|(lo, hi)| rng.gen_range(*lo..=*hi))
            .collect();
        let loss = f(&x);
        scored.push(Fit {
            x,
            loss,
            evaluations: 1,
        });
    }
    scored.sort_by(|a, b| a.loss.total_cmp(&b.loss));
    scored.truncate(keep.max(1));
    scored
}

/// Stage 2 — **Nelder–Mead** (the "downhill simplex" method).
///
/// The method keeps `d+1` points — a simplex, the simplest shape that can
/// enclose a direction in `d` dimensions (a triangle in 2-D, a tetrahedron in
/// 3-D). Each iteration it sorts them best → worst and tries to replace the
/// worst one, using only *comparisons* of function values:
///
/// 1. **Reflect** the worst point through the centroid of the others. If the
///    reflection is better than the second-worst but not the best, accept it —
///    the simplex has rolled downhill.
/// 2. **Expand**: if the reflection is the new best, try going twice as far in
///    that direction. Downhill was a good bet; bet more.
/// 3. **Contract**: if the reflection is still bad, the simplex has
///    over-stepped a valley. Pull the worst point halfway toward the centroid.
/// 4. **Shrink**: if even contraction fails, the simplex straddles something it
///    cannot resolve, so shrink every point toward the best one and re-try at
///    finer scale.
///
/// The shape crawls, stretches down long valleys, and squeezes into minima
/// without ever asking for a derivative. It stops when the simplex has
/// collapsed — the spread of its vertex losses falls under `tol` — or when the
/// evaluation budget runs out.
pub fn nelder_mead(
    f: &mut impl FnMut(&[f64]) -> f64,
    x0: &[f64],
    bounds: &[(f64, f64)],
    max_evals: usize,
    tol: f64,
) -> Fit {
    let d = x0.len();
    if d == 0 {
        return Fit {
            x: vec![],
            loss: f(&[]),
            evaluations: 1,
        };
    }
    let mut evals = 0usize;
    let mut score = |x: &[f64], evals: &mut usize| {
        let mut x = x.to_vec();
        clamp_to(&mut x, bounds);
        *evals += 1;
        f(&x)
    };

    // Initial simplex: the start point plus one perturbation per axis, sized
    // to 10% of that axis's range so the first moves are meaningful whatever
    // the parameter's scale.
    let mut simplex: Vec<(Vec<f64>, f64)> = Vec::with_capacity(d + 1);
    let l0 = score(x0, &mut evals);
    simplex.push((x0.to_vec(), l0));
    for i in 0..d {
        let (lo, hi) = bounds[i];
        let step = (hi - lo) * 0.10;
        let mut x = x0.to_vec();
        // Step away from the nearer bound so the simplex does not start
        // degenerate against a wall.
        x[i] = if x[i] + step <= hi {
            x[i] + step
        } else {
            x[i] - step
        };
        x[i] = x[i].clamp(lo, hi);
        let l = score(&x, &mut evals);
        simplex.push((x, l));
    }

    while evals < max_evals {
        simplex.sort_by(|a, b| a.1.total_cmp(&b.1));
        // Converged: every vertex agrees on the loss to within tolerance.
        if (simplex[d].1 - simplex[0].1).abs() <= tol {
            break;
        }
        // Centroid of all but the worst vertex — the direction "away from bad".
        let mut centroid = vec![0.0; d];
        for (x, _) in simplex.iter().take(d) {
            for i in 0..d {
                centroid[i] += x[i] / d as f64;
            }
        }
        let worst = simplex[d].clone();
        let axis: Vec<f64> = (0..d).map(|i| centroid[i] - worst.0[i]).collect();

        // 1. Reflect.
        let reflected: Vec<f64> =
            (0..d).map(|i| centroid[i] + ALPHA * axis[i]).collect();
        let lr = score(&reflected, &mut evals);
        if lr < simplex[d - 1].1 && lr >= simplex[0].1 {
            simplex[d] = (reflected, lr);
            continue;
        }
        // 2. Expand — the reflection is the new best, so push further.
        if lr < simplex[0].1 {
            let expanded: Vec<f64> =
                (0..d).map(|i| centroid[i] + GAMMA * axis[i]).collect();
            let le = score(&expanded, &mut evals);
            simplex[d] = if le < lr {
                (expanded, le)
            } else {
                (reflected, lr)
            };
            continue;
        }
        // 3. Contract — halfway back toward the centroid.
        let contracted: Vec<f64> =
            (0..d).map(|i| centroid[i] - RHO * axis[i]).collect();
        let lc = score(&contracted, &mut evals);
        if lc < worst.1 {
            simplex[d] = (contracted, lc);
            continue;
        }
        // 4. Shrink everything toward the current best.
        let best = simplex[0].0.clone();
        for entry in simplex.iter_mut().skip(1) {
            let x: Vec<f64> = (0..d)
                .map(|i| best[i] + SIGMA * (entry.0[i] - best[i]))
                .collect();
            let l = score(&x, &mut evals);
            *entry = (x, l);
        }
    }

    simplex.sort_by(|a, b| a.1.total_cmp(&b.1));
    let (mut x, loss) = simplex.remove(0);
    clamp_to(&mut x, bounds);
    Fit {
        x,
        loss,
        evaluations: evals,
    }
}

/// The full two-stage minimization: reconnaissance, then local descent from
/// each surviving neighbourhood, plus one descent from `warm_start` so the
/// search can never do worse than refining where we already are.
pub fn minimize(
    mut f: impl FnMut(&[f64]) -> f64,
    bounds: &[(f64, f64)],
    warm_start: &[f64],
    samples: usize,
    starts: usize,
    max_evals_per_start: usize,
    seed: u64,
) -> Fit {
    if bounds.is_empty() {
        return Fit {
            x: vec![],
            loss: f(&[]),
            evaluations: 1,
        };
    }
    let mut total_evals = 0usize;
    let mut best: Option<Fit> = None;

    let seeds = random_search(&mut f, bounds, samples, starts, seed);
    total_evals += samples;

    let mut candidates: Vec<Vec<f64>> = vec![warm_start.to_vec()];
    candidates.extend(seeds.into_iter().map(|s| s.x));

    for start in candidates {
        let fit =
            nelder_mead(&mut f, &start, bounds, max_evals_per_start, 1e-9);
        total_evals += fit.evaluations;
        if best.as_ref().is_none_or(|b| fit.loss < b.loss) {
            best = Some(fit);
        }
    }
    let mut best = best.expect("at least one start");
    best.evaluations = total_evals;
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(n: usize) -> Vec<(f64, f64)> {
        vec![(-5.0, 5.0); n]
    }

    #[test]
    fn nelder_mead_finds_the_minimum_of_a_quadratic_bowl() {
        let target = [1.5, -2.0, 0.25];
        let mut f = |x: &[f64]| {
            x.iter()
                .zip(target.iter())
                .map(|(a, b)| (a - b).powi(2))
                .sum::<f64>()
        };
        let fit =
            nelder_mead(&mut f, &[0.0, 0.0, 0.0], &bounds(3), 2000, 1e-12);
        for (got, want) in fit.x.iter().zip(target.iter()) {
            assert!(
                (got - want).abs() < 1e-3,
                "got {:?} want {target:?}",
                fit.x
            );
        }
    }

    #[test]
    fn nelder_mead_handles_a_curved_valley() {
        // Rosenbrock: the standard torture test for derivative-free methods —
        // a banana-shaped valley whose floor is nearly flat.
        let mut f = |x: &[f64]| {
            (1.0 - x[0]).powi(2) + 100.0 * (x[1] - x[0] * x[0]).powi(2)
        };
        let fit = nelder_mead(&mut f, &[-1.2, 1.0], &bounds(2), 20_000, 1e-14);
        assert!((fit.x[0] - 1.0).abs() < 0.02, "x = {:?}", fit.x);
        assert!((fit.x[1] - 1.0).abs() < 0.04, "x = {:?}", fit.x);
    }

    #[test]
    fn the_optimum_is_never_reported_outside_its_bounds() {
        // Minimum sits at 10.0, far outside the box: the answer must be the
        // boundary, not the unreachable true minimum.
        let mut f = |x: &[f64]| (x[0] - 10.0).powi(2);
        let fit = nelder_mead(&mut f, &[0.5], &[(0.0, 1.0)], 500, 1e-12);
        assert!(fit.x[0] <= 1.0 + 1e-12 && fit.x[0] >= 0.0);
        assert!(
            (fit.x[0] - 1.0).abs() < 1e-6,
            "should pin at the upper bound"
        );
    }

    #[test]
    fn random_restarts_escape_a_local_minimum_that_traps_a_single_start() {
        // Two wells: a shallow one at -2 (where we start) and the true one at
        // +2. A lone local descent stays in the shallow well.
        let f = |x: &[f64]| {
            let a = 0.5 * (x[0] + 2.0).powi(2) + 0.6;
            let b = (x[0] - 2.0).powi(2);
            a.min(b)
        };
        let trapped = nelder_mead(&mut { f }, &[-2.0], &bounds(1), 500, 1e-12);
        assert!(trapped.x[0] < 0.0, "the lone start should stay trapped");

        let escaped = minimize(f, &bounds(1), &[-2.0], 200, 4, 500, 7);
        assert!((escaped.x[0] - 2.0).abs() < 1e-3, "got {:?}", escaped.x);
        assert!(escaped.loss < trapped.loss);
    }

    #[test]
    fn the_search_is_deterministic_for_a_given_seed() {
        let f = |x: &[f64]| (x[0] - 0.3).powi(2) + (x[1] + 0.7).abs();
        let a = minimize(f, &bounds(2), &[0.0, 0.0], 100, 3, 300, 42);
        let b = minimize(f, &bounds(2), &[0.0, 0.0], 100, 3, 300, 42);
        assert_eq!(a.x, b.x);
        assert_eq!(a.evaluations, b.evaluations);
    }

    #[test]
    fn a_zero_dimensional_problem_is_a_single_evaluation() {
        // Every parameter pinned: there is nothing to search, and the fit is
        // just the loss at the pinned vector.
        let fit = minimize(|_| 4.2, &[], &[], 100, 3, 100, 1);
        assert_eq!(fit.loss, 4.2);
        assert!(fit.x.is_empty());
    }
}
