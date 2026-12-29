use super::*;
use crate::encounter::TokenEncounter;

const EPOCH: i64 = EARLIEST_PLAUSIBLE_MS;

/// The SHIPPED weights, like the sibling test module — never a copy, which
/// drifts silently the moment the defaults change.
fn w() -> DepthWeights {
    DepthWeights::default()
}

fn enc_at(
    surface: &str,
    ctx: EncounterContext,
    gloss: Option<&str>,
    at: i64,
) -> TokenEncounter {
    let mut e = TokenEncounter::new("es", surface, None);
    e.encounter_context = ctx;
    e.gloss = gloss.map(|g| g.to_string());
    e.occurred_at_ms = EPOCH + at;
    e
}

fn rev_at(
    lemma: &str,
    gloss: &str,
    dir: Direction,
    rating: u8,
    at: i64,
) -> ReviewEvent {
    let mut r = ReviewEvent::new("es", lemma, gloss, dir, rating);
    r.occurred_at_ms = EPOCH + at;
    r
}

fn lemma_of(e: &TokenEncounter) -> Option<String> {
    Some(e.surface.to_lowercase())
}

const DAY: i64 = 86_400_000;

/// A realistic mixed history: several words, several depths, and graded
/// reviews interleaved with passive exposure.
fn history() -> (Vec<TokenEncounter>, Vec<ReviewEvent>) {
    let encounters = vec![
        enc_at("saber", EncounterContext::Bare, None, DAY),
        enc_at("nube", EncounterContext::Glossed, Some("cloud"), 2 * DAY),
        enc_at("saber", EncounterContext::Glossed, Some("to know"), 3 * DAY),
        enc_at("pañuelo", EncounterContext::Bare, None, 4 * DAY),
        enc_at(
            "nube",
            EncounterContext::HoverGlossed,
            Some("cloud"),
            5 * DAY,
        ),
        enc_at("saber", EncounterContext::Bare, None, 6 * DAY),
    ];
    let reviews = vec![
        rev_at("nube", "cloud", Direction::Comprehension, 3, 4 * DAY),
        rev_at("saber", "to know", Direction::Comprehension, 2, 5 * DAY),
    ];
    (encounters, reviews)
}

/// The property the whole delta path rests on: folding a prefix and then
/// applying the tail must land in EXACTLY the state a single full fold
/// reaches. If this drifts, cached decks quietly disagree with freshly
/// folded ones and every downstream number is suspect.
#[test]
fn a_delta_fold_equals_a_full_fold_when_events_arrive_in_order() {
    let (encounters, reviews) = history();
    let now = EPOCH + 7 * DAY;

    let full = Deck::fold("es", &encounters, &reviews, w(), lemma_of);

    // Split at day 4: encounters 0..=3 and the first review land first.
    let mut delta =
        Deck::fold("es", &encounters[..4], &reviews[..1], w(), lemma_of);
    delta.fold_more("es", &encounters[4..], &reviews[1..], w(), lemma_of);

    assert_eq!(
        proficiency_map(&delta, now),
        proficiency_map(&full, now),
        "delta-folded proficiency must match a full fold"
    );
    assert_eq!(
        known_lemmas(&delta, Direction::Comprehension),
        known_lemmas(&full, Direction::Comprehension),
        "delta-folded maturity must match a full fold"
    );
}

/// The form/line bookkeeping has to survive the delta path too, and it is
/// the part most easily broken by an "efficient" rewrite: both caps are
/// re-applied after EVERY event precisely so that a restored deck plus a
/// tail lands where a full fold lands. Batching the trim to the end of a
/// fold would pass a full-fold test and silently diverge here.
#[test]
fn a_delta_fold_keeps_the_same_forms_and_lines_as_a_full_fold() {
    // Enough forms and lines to push past both caps, so the split lands
    // in the middle of trimming rather than before it starts.
    let mut encounters = Vec::new();
    let mut at = 0;
    for round in 0..4 {
        for form in ["mía", "mío", "mías", "míos"] {
            at += DAY;
            let mut e = enc_at("mío", EncounterContext::Bare, None, at);
            e.surface = form.into();
            e.source = Some(format!("episode:Show/Ep{round}:line:{form}"));
            encounters.push(e);
        }
    }
    let posesivo = |_: &TokenEncounter| Some("mío".to_string());

    let full = Deck::fold("es", &encounters, &[], w(), posesivo);
    assert_eq!(
        full.encountered_as["mío"].len(),
        MAX_FORM_REFS,
        "the caps did bite"
    );

    for split in 0..=encounters.len() {
        let mut delta =
            Deck::fold("es", &encounters[..split], &[], w(), posesivo);
        delta.fold_more("es", &encounters[split..], &[], w(), posesivo);
        assert_eq!(
            delta.encountered_as, full.encountered_as,
            "encountered_as diverged when split at {split}"
        );
    }
}

/// Splitting anywhere must work, not just at the one boundary a single
/// example happens to pick.
#[test]
fn a_delta_fold_equals_a_full_fold_at_every_split_point() {
    let (encounters, reviews) = history();
    let now = EPOCH + 7 * DAY;
    let full = proficiency_map(
        &Deck::fold("es", &encounters, &reviews, w(), lemma_of),
        now,
    );

    for split in 0..=encounters.len() {
        // Keep reviews on the same time side as the encounter split so the
        // combined stream stays monotonic — the delta path's precondition.
        let cut = EPOCH + (split as i64) * DAY;
        let (early, late): (Vec<_>, Vec<_>) = reviews
            .iter()
            .cloned()
            .partition(|r| r.occurred_at_ms < cut);

        let mut delta =
            Deck::fold("es", &encounters[..split], &early, w(), lemma_of);
        delta.fold_more("es", &encounters[split..], &late, w(), lemma_of);

        assert_eq!(
            proficiency_map(&delta, now),
            full,
            "split at {split} diverged from a full fold"
        );
    }
}

/// The precondition made visible: applied OUT of order, a delta fold does
/// NOT match. This is why the cache must detect a backdated arrival and
/// rebuild instead — an Anki seed import or an offline device catching up
/// produces exactly this shape.
#[test]
fn an_out_of_order_delta_diverges_which_is_why_the_cache_rebuilds() {
    let (encounters, reviews) = history();
    let now = EPOCH + 7 * DAY;
    let full = Deck::fold("es", &encounters, &reviews, w(), lemma_of);

    // Apply the LATER half first, then the earlier half — a backdated
    // batch.
    let mut backwards =
        Deck::fold("es", &encounters[4..], &reviews[1..], w(), lemma_of);
    backwards.fold_more("es", &encounters[..4], &reviews[..1], w(), lemma_of);

    assert_ne!(
        proficiency_map(&backwards, now),
        proficiency_map(&full, now),
        "if this ever passes, the ordering guard is no longer load-bearing \
         and the delta path's precondition should be revisited"
    );
}
