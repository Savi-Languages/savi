use super::*;

#[test]
fn depth_weights_round_trip_through_the_trainers_array() {
    let w = DepthWeights::ANCHORED;
    assert_eq!(DepthWeights::from_array(w.to_array()), w);
    assert_eq!(DepthWeights::NAMES.len(), DEPTH_WEIGHT_COUNT);
    assert_eq!(DepthWeights::BOUNDS.len(), DEPTH_WEIGHT_COUNT);
    assert_eq!(w.to_array().len(), DEPTH_WEIGHT_COUNT);
}

// ---- sense keys & fold ----------------------------------------------

#[test]
fn shipped_weights_differ_from_anchored_only_where_a_fit_was_adopted() {
    // The shipped JSON is the ACTIVE vector, and this test is the speed
    // bump that makes every adoption visible in review: adding a fitted
    // parameter REQUIRES editing this list, so a weight can never move
    // without someone writing down that it moved.
    //
    // Adopted 2026-08-01 (SV-23): `passiveSeedStability` 0.4872 → 0.02.
    // ANCHORED's value was `initial_stability(1)` — the model asserting
    // that hearing a word once leaves it as strong as failing a review of
    // it. See `data/depth_weights.json` for the evidence and for why 0.02
    // rather than the optimizer's boundary value.
    const ADOPTED: [&str; 1] = ["passiveSeedStability"];

    let active = DepthWeights::default().to_array();
    let anchored = DepthWeights::ANCHORED.to_array();
    for (i, name) in DepthWeights::NAMES.iter().enumerate() {
        if ADOPTED.contains(name) {
            assert_ne!(
                active[i], anchored[i],
                "{name} is listed as adopted but still equals ANCHORED"
            );
        } else {
            assert_eq!(
                active[i], anchored[i],
                "{name} moved without being listed in ADOPTED"
            );
        }
    }
    assert_eq!(DepthWeights::default().passive_seed_stability, 0.02);
}

#[test]
fn a_partial_weights_file_falls_back_to_anchored() {
    let partial: DepthWeights =
        serde_json::from_str(r#"{"glossed": 0.03}"#).unwrap();
    assert_eq!(partial.glossed, 0.03);
    assert_eq!(partial.bare_read, DepthWeights::ANCHORED.bare_read);
    assert_eq!(
        partial.hover_difficulty_step,
        DepthWeights::ANCHORED.hover_difficulty_step
    );
}

#[test]
fn weight_array_round_trips_in_a_stable_order() {
    let w = DepthWeights::ANCHORED;
    assert_eq!(DepthWeights::from_array(w.to_array()), w);
    assert_eq!(DepthWeights::NAMES.len(), DEPTH_WEIGHT_COUNT);
    assert_eq!(DepthWeights::BOUNDS.len(), DEPTH_WEIGHT_COUNT);
    // Every anchored value must sit inside its own fit bounds, or the
    // optimizer cannot even start from where we are.
    for (i, v) in w.to_array().iter().enumerate() {
        let (lo, hi) = DepthWeights::BOUNDS[i];
        assert!(
            *v >= lo && *v <= hi,
            "{} = {v} outside [{lo}, {hi}]",
            DepthWeights::NAMES[i]
        );
    }
    // NAMES must be the serde field names, so a report and a JSON file
    // never disagree about which number is which.
    let json = serde_json::to_value(w).unwrap();
    for name in DepthWeights::NAMES {
        assert!(
            json.get(name).is_some(),
            "missing field {name} in serde output"
        );
    }
}
