use super::{CalibrationBin, TrainingReport};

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
