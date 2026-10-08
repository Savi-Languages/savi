//! SV-23: fitting the review depth weights to observed review outcomes.
//!
//! `DepthWeights` credits passive encounters with fractions of a Good review's
//! stability gain. Those fractions were reasoned from the retrieval-practice
//! literature, never fitted. Every explicit rating, though, is a ground-truth
//! observation: the model predicted a recall probability `R`, and the user
//! either recalled or did not. That makes the weights an estimation problem.
//!
//! # What kind of model this is
//!
//! `Deck::fold` is a **mechanistic** model, not a feature-vector one. There is
//! no design matrix: the map from history to prediction is a simulator that
//! walks events in time order and mutates stability/difficulty/anchor by the
//! FSRS-4.5 equations, and θ are knobs *inside* it. Model structure substitutes
//! for data — the shape of forgetting is given by theory rather than learned,
//! so the log is spent on ten numbers instead of on discovering a curve. That
//! is what makes this tractable at personal-tool scale while refitting the
//! 17-weight FSRS vector is not.
//!
//! # The pipeline
//!
//! ```text
//! extract ──► Dataset::prepare  (lemmatize once, apply exclusions)
//!               │
//!               ├─► baselines: base-rate vs anchored           [loss]
//!               │     └─ anchored loses to a constant? STOP and report.
//!               │
//!               ├─► forward selection under the LRT            [select]
//!               │     └─ which of the ten knobs may move at all
//!               │
//!               └─► 5-fold CV grouped by card                  [cv]
//!                     └─ ship only if it generalizes
//! ```

pub mod cv;
pub mod dataset;
pub mod encounters;
pub mod loss;
pub mod optim;
pub mod select;

#[cfg(feature = "postgres")]
pub mod extract;

#[cfg(test)]
mod synthetic;

use savi_core::review::DepthWeights;

use dataset::Dataset;
use loss::{CalibrationBin, LossStats};
use select::{SearchBudget, Selection, CHI2_1DF_BONFERRONI};

/// Everything one training run learned — written to stdout as a human report
/// and to disk as JSON.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingReport {
    pub lang: String,
    pub snapshot_seq: Option<i64>,
    pub reviews_in_log: usize,
    pub encounters_replayed: usize,
    pub encounters_dropped_unreviewed: usize,
    pub examples: usize,
    pub exclusions: dataset::Exclusions,
    pub first_review_examples: usize,
    /// (exploration, urgency, unknown) among the kept examples — how much of
    /// this dataset was NOT chosen by the model being validated.
    pub selection_counts: (usize, usize, usize),
    /// Why the predictions look the way they do. `predicted_r` is a function of
    /// exactly (stability, elapsed_days), so when calibration is broken these
    /// percentiles say which of the two is responsible — and only one of them
    /// is something the depth weights can move.
    pub state_at_review: StatePercentiles,
    /// The floor: a constant predictor at the observed pass rate.
    pub base_rate: LossStats,
    pub anchored: LossStats,
    pub fitted: LossStats,
    /// Set when the anchored model fails to beat the base rate. The run stops
    /// here — tuning depth weights is the wrong response to a model that knows
    /// less than a single number.
    pub halted: Option<String>,
    pub selection: Option<Selection>,
    pub cv: Option<cv::CvResult>,
    pub calibration_anchored: Vec<CalibrationBin>,
    pub calibration_fitted: Vec<CalibrationBin>,
    /// Fit quality split by whether the card had been graded before.
    ///
    /// The two halves are governed by different machinery and this is the only
    /// place that shows it: a card's FIRST rating is predicted from state built
    /// purely by passive encounters (depth weights + seed — SV-23's territory),
    /// while a repeat rating is predicted from state the pre-trained FSRS-17
    /// vector produced, which SV-23 explicitly does not refit. A fix that helps
    /// one and not the other is doing exactly what it should.
    pub by_history: Vec<HistorySplit>,
    /// Observed recall against how many times the word had been encountered
    /// before the rating — the raw signal, with no model in the way.
    ///
    /// This is the question underneath the whole feature: does more passive
    /// exposure actually predict recall? If observed recall is flat across
    /// these buckets there is nothing for any weighting scheme to find, and
    /// that is a product finding, not a fitting problem.
    pub by_exposure: Vec<ExposureBucket>,
    /// The vector recommended for `data/depth_weights.json`. Equals ANCHORED
    /// unless every gate passed.
    pub recommended: DepthWeights,
    pub adopt: bool,
}

/// Observed recall at a given amount of prior exposure.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExposureBucket {
    pub min_encounters: usize,
    pub max_encounters: usize,
    pub n: usize,
    pub observed_recall: f64,
    pub mean_predicted: f64,
}

fn exposure_buckets(
    dataset: &Dataset,
    weights: DepthWeights,
) -> Vec<ExposureBucket> {
    let exposures = dataset.prior_exposures();
    let firsts: std::collections::HashSet<&String> = dataset
        .examples()
        .iter()
        .filter(|e| e.prior_reviews == 0)
        .map(|e| &e.review_id)
        .collect();
    let rows: Vec<(usize, f64, bool)> = dataset
        .observe(weights)
        .into_iter()
        .filter(|o| firsts.contains(&o.review_id))
        .filter_map(|o| {
            let n = *exposures.get(&o.review_id)?;
            Some((n, o.predicted_r?, o.recalled))
        })
        .collect();

    [(0, 2), (3, 4), (5, 7), (8, 12), (13, 20), (21, usize::MAX)]
        .into_iter()
        .filter_map(|(lo, hi)| {
            let inside: Vec<&(usize, f64, bool)> = rows
                .iter()
                .filter(|(n, _, _)| *n >= lo && *n <= hi)
                .collect();
            if inside.is_empty() {
                return None;
            }
            let n = inside.len();
            Some(ExposureBucket {
                min_encounters: lo,
                max_encounters: hi,
                n,
                observed_recall: inside.iter().filter(|(_, _, y)| *y).count()
                    as f64
                    / n as f64,
                mean_predicted: inside.iter().map(|(_, r, _)| r).sum::<f64>()
                    / n as f64,
            })
        })
        .collect()
}

/// One row of the first-rating vs repeat-rating breakdown.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySplit {
    /// "first rating" (state is purely passive) or "repeat rating" (state came
    /// out of a full FSRS update).
    pub group: &'static str,
    pub n: usize,
    pub anchored: LossStats,
    pub fitted: LossStats,
}

fn history_split(
    dataset: &Dataset,
    anchored: DepthWeights,
    fitted: DepthWeights,
) -> Vec<HistorySplit> {
    let firsts: std::collections::HashSet<String> = dataset
        .examples()
        .iter()
        .filter(|e| e.prior_reviews == 0)
        .map(|e| e.review_id.clone())
        .collect();

    let split = |w: DepthWeights, want_first: bool| {
        let preds: Vec<(f64, bool)> = dataset
            .observe(w)
            .into_iter()
            .filter(|o| dataset.kept_ids().contains(&o.review_id))
            .filter(|o| firsts.contains(&o.review_id) == want_first)
            .filter_map(|o| o.predicted_r.map(|r| (r, o.recalled)))
            .collect();
        loss::evaluate(&preds)
    };

    [("first rating", true), ("repeat rating", false)]
        .into_iter()
        .map(|(group, want_first)| {
            let a = split(anchored, want_first);
            HistorySplit {
                group,
                n: a.n,
                anchored: a,
                fitted: split(fitted, want_first),
            }
        })
        .collect()
}

/// Percentiles of the two numbers a prediction is made from.
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatePercentiles {
    pub elapsed_days_p25: f64,
    pub elapsed_days_median: f64,
    pub elapsed_days_p75: f64,
    pub stability_p25: f64,
    pub stability_median: f64,
    pub stability_p75: f64,
    /// Share of examples whose forgetting clock had run for under a day —
    /// i.e. where a passive encounter reset the anchor just before the review.
    pub share_elapsed_under_1_day: f64,
}

fn percentile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() - 1) as f64 * q).round() as usize;
    sorted[idx]
}

fn state_percentiles(
    obs: &[savi_core::review::ReviewObservation],
    kept: &std::collections::HashSet<String>,
) -> StatePercentiles {
    let mut elapsed: Vec<f64> = Vec::new();
    let mut stability: Vec<f64> = Vec::new();
    for o in obs.iter().filter(|o| kept.contains(&o.review_id)) {
        if let (Some(e), Some(s)) = (o.elapsed_days, o.stability) {
            elapsed.push(e);
            stability.push(s);
        }
    }
    elapsed.sort_by(f64::total_cmp);
    stability.sort_by(f64::total_cmp);
    let under_day = elapsed.iter().filter(|e| **e < 1.0).count();
    StatePercentiles {
        elapsed_days_p25: percentile(&elapsed, 0.25),
        elapsed_days_median: percentile(&elapsed, 0.50),
        elapsed_days_p75: percentile(&elapsed, 0.75),
        stability_p25: percentile(&stability, 0.25),
        stability_median: percentile(&stability, 0.50),
        stability_p75: percentile(&stability, 0.75),
        share_elapsed_under_1_day: if elapsed.is_empty() {
            0.0
        } else {
            under_day as f64 / elapsed.len() as f64
        },
    }
}

/// Run the whole pipeline over a prepared dataset.
///
/// `force` continues past the base-rate halt. The halt exists because a model
/// that loses to a constant usually has a problem no weight tuning will fix —
/// but "usually" is not "always", and the cheapest way to tell the two apart is
/// to fit anyway and see whether the fit recovers. A forced run still reports
/// the halt and still refuses to adopt.
pub fn run(
    dataset: &Dataset,
    lang: &str,
    snapshot_seq: Option<i64>,
    budget: SearchBudget,
    force: bool,
) -> TrainingReport {
    let anchored = DepthWeights::ANCHORED;
    let anchored_preds = dataset.predictions(anchored, None);
    let base_rate = loss::base_rate_loss(&anchored_preds);
    let anchored_stats = loss::evaluate(&anchored_preds);
    let first_review_examples = dataset
        .examples()
        .iter()
        .filter(|e| e.prior_reviews == 0)
        .count();

    let mut report = TrainingReport {
        lang: lang.to_string(),
        snapshot_seq,
        reviews_in_log: dataset.n_reviews_total(),
        encounters_replayed: dataset.n_encounters(),
        encounters_dropped_unreviewed: dataset.encounters_dropped_unreviewed,
        examples: dataset.examples().len(),
        exclusions: dataset.exclusions,
        first_review_examples,
        selection_counts: dataset.selection_counts(),
        state_at_review: state_percentiles(
            &dataset.observe(anchored),
            dataset.kept_ids(),
        ),
        base_rate,
        anchored: anchored_stats,
        fitted: anchored_stats,
        halted: None,
        selection: None,
        cv: None,
        calibration_anchored: loss::calibration(&anchored_preds, 10),
        calibration_fitted: Vec::new(),
        by_history: history_split(dataset, anchored, anchored),
        by_exposure: exposure_buckets(dataset, anchored),
        recommended: anchored,
        adopt: false,
    };

    if report.examples < 30 {
        report.halted = Some(format!(
            "only {} usable examples after exclusions — too few to fit \
             anything",
            report.examples
        ));
        return report;
    }

    // The stop condition agreed in the design: a model with the whole event
    // history in front of it that cannot beat a constant has a problem deeper
    // than its depth weights, and fitting them would paper over it.
    if anchored_stats.log_loss >= base_rate.log_loss {
        report.halted = Some(format!(
            "the anchored model ({:.4} nats) does not beat a constant \
             predictor ({:.4} nats). \
             The calibration table below shows where the memory model is \
              mispredicting.",
            anchored_stats.log_loss, base_rate.log_loss
        ));
        if !force {
            return report;
        }
    }

    let support = dataset.support();
    let selection = select::forward_select(
        |w| loss::evaluate(&dataset.predictions(w, None)).log_likelihood,
        &support,
        budget,
        CHI2_1DF_BONFERRONI,
    );

    let free: Vec<usize> = (0..savi_core::review::DEPTH_WEIGHT_COUNT)
        .filter(|i| selection.verdicts[*i].freed)
        .collect();

    let fitted_preds = dataset.predictions(selection.weights, None);
    report.fitted = loss::evaluate(&fitted_preds);
    report.calibration_fitted = loss::calibration(&fitted_preds, 10);
    report.by_history = history_split(dataset, anchored, selection.weights);

    let cv = cv::cross_validate(dataset, &free, 5, budget, budget.seed);
    // A halted run never adopts, however good the fit looks. The halt means we
    // do not yet understand the model's failure, and adopting weights fitted
    // through an unexplained failure is how a data bug becomes a parameter.
    report.adopt = cv.adopt && report.halted.is_none();
    report.recommended = if report.adopt {
        selection.weights
    } else {
        anchored
    };
    report.selection = Some(selection);
    report.cv = Some(cv);
    report
}

impl TrainingReport {
    /// The human-readable report. Printed by the CLI; the JSON beside it is
    /// for the weights file's provenance block.
    pub fn render(&self) -> String {
        use std::fmt::Write;
        let mut s = String::new();
        let _ = writeln!(s, "SV-23 depth-weight training — lang={}", self.lang);
        if let Some(seq) = self.snapshot_seq {
            let _ = writeln!(s, "snapshot: events_seq <= {seq}");
        }
        let _ = writeln!(s, "\n── dataset ──");
        let _ = writeln!(s, "  ratings in log        {}", self.reviews_in_log);
        let _ = writeln!(
            s,
            "  encounters replayed   {} ({} dropped: lemma never reviewed)",
            self.encounters_replayed, self.encounters_dropped_unreviewed
        );
        let _ = writeln!(
            s,
            "  excluded              {} no prior state, {} same-session \
             repeats",
            self.exclusions.no_prior_state, self.exclusions.same_session_repeat
        );
        let _ = writeln!(
            s,
            "  usable examples       {}  ({} of them a card's first rating)",
            self.examples, self.first_review_examples
        );
        let _ = writeln!(
            s,
            "  observed recall rate  {:.3}",
            self.anchored.observed_rate
        );
        let (explore, urgency, unknown) = self.selection_counts;
        let _ = writeln!(
            s,
            "  selection             {explore} exploration / {urgency} urgency \
                 / {unknown} unknown"
        );
        if explore < 100 {
            let _ = writeln!(
                s,
                "    ⚠ every result below describes words the SCHEDULER chose \
                 to ask about.\n      \
                 The exploration slice is the only unbiased sample; it needs \
                  to grow\n      \
                 before any of this can be called a measurement of the model."
            );
        }

        let st = &self.state_at_review;
        let _ = writeln!(
            s,
            "\n── what the prediction was made from (p25 / median / p75) ──"
        );
        let _ = writeln!(
            s,
            "  days since anchor     {:.2} / {:.2} / {:.2}   ({:.0}% under one \
                 day)",
            st.elapsed_days_p25,
            st.elapsed_days_median,
            st.elapsed_days_p75,
            st.share_elapsed_under_1_day * 100.0
        );
        let _ = writeln!(
            s,
            "  stability (days)      {:.2} / {:.2} / {:.2}",
            st.stability_p25, st.stability_median, st.stability_p75
        );

        if !self.by_exposure.is_empty() {
            let _ = writeln!(
                s,
                "\n── does more exposure predict recall? (first ratings only, \
                     no model) ──"
            );
            let _ = writeln!(
                s,
                "  {:<16} {:>6} {:>11} {:>11}",
                "encounters", "n", "observed", "predicted"
            );
            for b in &self.by_exposure {
                let label = if b.max_encounters == usize::MAX {
                    format!("{}+", b.min_encounters)
                } else {
                    format!("{}–{}", b.min_encounters, b.max_encounters)
                };
                let _ = writeln!(
                    s,
                    "  {:<16} {:>6} {:>11.3} {:>11.3}",
                    label, b.n, b.observed_recall, b.mean_predicted
                );
            }
        }

        let _ = writeln!(s, "\n── log-loss (nats, lower is better) ──");
        let _ = writeln!(
            s,
            "  base rate (constant)  {:.4}",
            self.base_rate.log_loss
        );
        let _ = writeln!(
            s,
            "  anchored weights      {:.4}   mean prediction {:.3}",
            self.anchored.log_loss, self.anchored.mean_prediction
        );
        if self.halted.is_none() {
            let _ = writeln!(
                s,
                "  fitted weights        {:.4}   mean prediction {:.3}",
                self.fitted.log_loss, self.fitted.mean_prediction
            );
        }

        if let Some(halt) = &self.halted {
            let _ = writeln!(s, "\n⚠ HALTED — {halt}");
            if self.selection.is_none() {
                let _ = writeln!(
                    s,
                    "  (re-run with --force to fit anyway, as a diagnostic)"
                );
                let _ = write!(
                    s,
                    "{}",
                    render_calibration("anchored", &self.calibration_anchored)
                );
                return s;
            }
            let _ = writeln!(
                s,
                "  --force: fitting anyway, for diagnosis. \
                 Nothing will be adopted."
            );
        }

        if let Some(sel) = &self.selection {
            let _ = writeln!(
                s,
                "\n── which weights the data can move (χ² bar {:.2}, \
                     uncorrected {:.2}) ──",
                sel.threshold, sel.threshold_uncorrected
            );
            let _ = writeln!(
                s,
                "  {:<24} {:>8} {:>8} {:>8} {:>9}  {}",
                "parameter", "anchored", "fitted", "χ²", "support", "verdict"
            );
            for v in &sel.verdicts {
                let _ = writeln!(
                    s,
                    "  {:<24} {:>8.3} {:>8.3} {:>8.2} {:>9}  {}",
                    v.name,
                    v.anchored,
                    v.fitted,
                    v.chi2,
                    v.support,
                    if v.freed { "FREED" } else { "pinned" }
                );
            }
            let _ = writeln!(s, "  ({} evaluations)", sel.evaluations);
        }

        if let Some(cv) = &self.cv {
            let _ = writeln!(
                s,
                "\n── {}-fold cross-validation, grouped by card ──",
                cv.folds
            );
            let _ = writeln!(
                s,
                "  anchored (out-of-fold) {:.4}",
                cv.anchored.log_loss
            );
            let _ = writeln!(
                s,
                "  fitted   (out-of-fold) {:.4}",
                cv.fitted.log_loss
            );
            let _ = writeln!(
                s,
                "  improvement            {:+.4} ± {:.4}  ({:.2} SE)",
                cv.improvement, cv.stderr, cv.z
            );
            let _ = writeln!(s, "  {}", cv.note);
        }

        if !self.by_history.is_empty() {
            let _ = writeln!(s, "\n── first rating vs repeat rating ──");
            let _ = writeln!(
                s,
                "  {:<15} {:>5} {:>22} {:>22}",
                "", "n", "anchored (loss/pred)", "fitted (loss/pred)"
            );
            for h in &self.by_history {
                let _ = writeln!(
                    s,
                    "  {:<15} {:>5} {:>14.4} {:>7.3} {:>14.4} {:>7.3}",
                    h.group,
                    h.n,
                    h.anchored.log_loss,
                    h.anchored.mean_prediction,
                    h.fitted.log_loss,
                    h.fitted.mean_prediction
                );
            }
            for h in &self.by_history {
                let _ = writeln!(
                    s,
                    "  {:<15} observed {:.3}",
                    h.group, h.anchored.observed_rate
                );
            }
        }

        let _ = write!(
            s,
            "\n{}",
            render_calibration("anchored", &self.calibration_anchored)
        );
        if !self.calibration_fitted.is_empty() {
            let _ = write!(
                s,
                "{}",
                render_calibration("fitted", &self.calibration_fitted)
            );
        }

        let _ = writeln!(
            s,
            "\n── recommendation ──\n  {}",
            if self.adopt {
                "ADOPT — write `recommended` into \
                     crates/savi-core/data/depth_weights.json"
            } else {
                "KEEP ANCHORED — no change to depth_weights.json"
            }
        );
        s
    }
}

fn render_calibration(label: &str, bins: &[CalibrationBin]) -> String {
    use std::fmt::Write;
    let mut s = String::new();
    let _ = writeln!(s, "── calibration ({label}) ──");
    let _ = writeln!(
        s,
        "  {:<12} {:>6} {:>10} {:>10} {:>8}",
        "bucket", "n", "predicted", "observed", "gap"
    );
    for b in bins.iter().filter(|b| b.n > 0) {
        let _ = writeln!(
            s,
            "  {:.1}–{:.1}        {:>6} {:>10.3} {:>10.3} {:>+8.3}",
            b.lo,
            b.hi,
            b.n,
            b.mean_predicted,
            b.observed,
            b.observed - b.mean_predicted
        );
    }
    s
}
