use super::*;
use crate::encounter::{LearningAction, TokenEncounter};
use crate::vocab::{aggregate_into, buckets_over, Bucket, LemmaAgg};

const EPOCH: i64 = EARLIEST_PLAUSIBLE_MS;
const DAY: i64 = 86_400_000;

fn enc(
    surface: &str,
    ctx: EncounterContext,
    gloss: Option<&str>,
    at: i64,
) -> TokenEncounter {
    let mut e = TokenEncounter::new("es", surface, None);
    e.encounter_context = ctx;
    e.gloss = gloss.map(str::to_string);
    e.occurred_at_ms = EPOCH + at;
    e
}

fn rev(lemma: &str, gloss: &str, rating: u8, at: i64) -> ReviewEvent {
    let mut r =
        ReviewEvent::new("es", lemma, gloss, Direction::Comprehension, rating);
    r.occurred_at_ms = EPOCH + at;
    r
}

fn act(mut a: LearningAction, at: i64) -> LearningAction {
    a.occurred_at_ms = EPOCH + at;
    a
}

fn lemma_of(e: &TokenEncounter) -> Option<String> {
    Some(e.surface.to_lowercase())
}

fn fold(
    encs: &[TokenEncounter],
    acts: &[LearningAction],
    revs: &[ReviewEvent],
) -> (Deck, HashMap<String, LemmaAgg>) {
    let deck = Deck::fold("es", encs, revs, DepthWeights::default(), lemma_of);
    let mut aggs = HashMap::new();
    aggregate_into(&mut aggs, "es", encs, acts, lemma_of);
    (deck, aggs)
}

/// The OLD gains algorithm, verbatim in shape: the full bucket rule
/// replayed over the prefix of the log that existed at `at_ms`.
fn buckets_at(
    at_ms: i64,
    encs: &[TokenEncounter],
    acts: &[LearningAction],
    revs: &[ReviewEvent],
) -> HashMap<String, Bucket> {
    let encs_before: Vec<_> = encs
        .iter()
        .filter(|e| e.occurred_at_ms < at_ms)
        .cloned()
        .collect();
    let acts_before: Vec<_> = acts
        .iter()
        .filter(|a| a.occurred_at_ms < at_ms)
        .cloned()
        .collect();
    let revs_before: Vec<_> = revs
        .iter()
        .filter(|r| r.occurred_at_ms < at_ms)
        .cloned()
        .collect();
    let mut out = buckets_over("es", &encs_before, &acts_before, lemma_of);
    let deck = Deck::fold(
        "es",
        &encs_before,
        &revs_before,
        DepthWeights::default(),
        lemma_of,
    );
    let mature = known_lemmas(&deck, Direction::Comprehension);
    for (lemma, bucket) in out.iter_mut() {
        if *bucket != Bucket::Known && mature.contains(lemma) {
            *bucket = Bucket::Known;
        }
    }
    out
}

/// `(known, word_box, new)` gained since `from_ms`, the OLD way.
fn gains_by_replay(
    from_ms: i64,
    encs: &[TokenEncounter],
    acts: &[LearningAction],
    revs: &[ReviewEvent],
) -> (u32, u32, u32) {
    let (deck, aggs) = fold(encs, acts, revs);
    let mut now_buckets = crate::vocab::buckets_from_aggs(&aggs);
    for lemma in known_lemmas(&deck, Direction::Comprehension) {
        now_buckets.insert(lemma, Bucket::Known);
    }
    let before = buckets_at(from_ms, encs, acts, revs);
    let mut out = (0, 0, 0);
    for (lemma, bucket) in &now_buckets {
        if before.get(lemma) == Some(bucket) {
            continue;
        }
        match bucket {
            Bucket::Known => out.0 += 1,
            Bucket::WordBox => out.1 += 1,
            Bucket::New => out.2 += 1,
        }
    }
    out
}

/// `(known, word_box, new)` gained since `from_ms`, the NEW way.
fn gains_by_entry(
    from_ms: i64,
    encs: &[TokenEncounter],
    acts: &[LearningAction],
    revs: &[ReviewEvent],
) -> (u32, u32, u32) {
    let (deck, aggs) = fold(encs, acts, revs);
    let mut out = (0, 0, 0);
    for standing in bucket_standings(&deck, &aggs).values() {
        if !standing.entered_since(from_ms) {
            continue;
        }
        match standing.bucket {
            Bucket::Known => out.0 += 1,
            Bucket::WordBox => out.1 += 1,
            Bucket::New => out.2 += 1,
        }
    }
    out
}

/// A history exercising every road into every bucket: passive exposure
/// (New → WordBox), an explicit mark (→ Known), an Anki seed, and reviews
/// spaced far enough apart to cross the maturity line.
#[allow(clippy::type_complexity)]
fn history() -> (Vec<TokenEncounter>, Vec<LearningAction>, Vec<ReviewEvent>) {
    let encounters = vec![
        // "perro": met twice, long ago — settled in the word box and
        // has not moved since. The case membership counting gets wrong.
        enc("perro", EncounterContext::Bare, None, 10 * DAY),
        enc("perro", EncounterContext::Bare, None, 11 * DAY),
        // "nube": met once at 100d (New), again at 190d (WordBox).
        enc("nube", EncounterContext::Bare, None, 100 * DAY),
        enc("nube", EncounterContext::Glossed, Some("cloud"), 190 * DAY),
        // "gato": reviewed into maturity, never marked.
        enc("gato", EncounterContext::Glossed, Some("cat"), 20 * DAY),
        // "pañuelo": met once recently and left there.
        enc("pañuelo", EncounterContext::Bare, None, 185 * DAY),
        // "saber": marked known long after being met.
        enc("saber", EncounterContext::Bare, None, 30 * DAY),
    ];
    let actions = vec![
        act(LearningAction::marked_known("es", "saber"), 150 * DAY),
        act(
            LearningAction::anki_seed("es", "libro", 60, "core"),
            170 * DAY,
        ),
        act(LearningAction::flagged("es", "nube", None), 195 * DAY),
    ];
    let reviews = vec![
        rev("gato", "cat", 4, 40 * DAY),
        rev("gato", "cat", 4, 70 * DAY),
        rev("gato", "cat", 4, 120 * DAY),
    ];
    (encounters, actions, reviews)
}

/// **The migration's whole justification.** Entry instants must answer the
/// gains question exactly as replaying the prefix did — at every window,
/// not one convenient one.
#[test]
fn entry_instants_agree_with_replaying_the_prefix() {
    let (encs, acts, revs) = history();
    // Every window from "just now" out past the whole history, so no
    // single lucky cutoff can carry the test.
    for days in [
        0, 1, 3, 5, 8, 15, 21, 30, 45, 60, 90, 120, 150, 180, 200, 365,
    ] {
        let from = EPOCH + 200 * DAY - days * DAY;
        assert_eq!(
            gains_by_entry(from, &encs, &acts, &revs),
            gains_by_replay(from, &encs, &acts, &revs),
            "the {days}-day window must agree with a prefix replay"
        );
    }
}

/// The same equivalence, for a history with NO reviews at all — the
/// vocab-only path, which is most users most of the time.
#[test]
fn entry_instants_agree_with_the_prefix_replay_without_any_reviews() {
    let (encs, acts, _) = history();
    for days in [1, 7, 30, 90, 365] {
        let from = EPOCH + 200 * DAY - days * DAY;
        assert_eq!(
            gains_by_entry(from, &encs, &acts, &[]),
            gains_by_replay(from, &encs, &acts, &[]),
            "the {days}-day window must agree with a prefix replay"
        );
    }
}

/// A word that settled long ago must never read as progress, however wide
/// the window — the "congratulated for standing still" bug.
#[test]
fn a_word_that_has_not_moved_is_never_a_gain() {
    let (encs, acts, revs) = history();
    let (deck, aggs) = fold(&encs, &acts, &revs);
    let standings = bucket_standings(&deck, &aggs);

    let perro = standings.get("perro").expect("perro is tracked");
    assert_eq!(perro.bucket, Bucket::WordBox, "met twice, never marked");
    assert_eq!(
        perro.entered_at_ms,
        Some(EPOCH + 11 * DAY),
        "it entered the box on its SECOND exposure, not its most recent"
    );
    assert!(
        !perro.entered_since(EPOCH + 20 * DAY),
        "settled 9 days before the cutoff"
    );
}

/// A repeat exposure of a word already in the box must not reset its
/// entry — otherwise every re-watch would re-report the same word as
/// newly learned, forever.
#[test]
fn a_repeat_exposure_does_not_reset_the_entry() {
    let encs = vec![
        enc("perro", EncounterContext::Bare, None, DAY),
        enc("perro", EncounterContext::Bare, None, 2 * DAY),
        enc("perro", EncounterContext::Bare, None, 90 * DAY),
    ];
    let (deck, aggs) = fold(&encs, &[], &[]);

    let standings = bucket_standings(&deck, &aggs);
    assert_eq!(
        standings["perro"].entered_at_ms,
        Some(EPOCH + 2 * DAY),
        "the third exposure changes nothing — it was already in the box"
    );
}

/// Entering a bucket is counted ONCE, as the bucket the word is in now.
#[test]
fn a_word_that_moved_on_counts_only_in_its_current_bucket() {
    let encs = vec![
        enc("nube", EncounterContext::Bare, None, 100 * DAY),
        enc("nube", EncounterContext::Bare, None, 190 * DAY),
    ];
    let (deck, aggs) = fold(&encs, &[], &[]);
    let standings = bucket_standings(&deck, &aggs);

    assert_eq!(standings["nube"].bucket, Bucket::WordBox);
    assert_eq!(standings["nube"].entered_at_ms, Some(EPOCH + 190 * DAY));
    // A 30-day window from day 200 catches the move to WordBox, and does
    // NOT also credit the New it left behind.
    assert_eq!(
        gains_by_entry(EPOCH + 170 * DAY, &encs, &[], &[]),
        (0, 1, 0),
        "one word moved, into one bucket"
    );
}

/// Maturity is the OTHER road into Known, and it must be timestamped by
/// the review that crossed the line — not by the word's first review.
#[test]
fn maturity_is_timestamped_by_the_review_that_crossed_the_line() {
    let encs = vec![enc(
        "gato",
        EncounterContext::Glossed,
        Some("cat"),
        20 * DAY,
    )];
    let revs = vec![
        rev("gato", "cat", 4, 40 * DAY),
        rev("gato", "cat", 4, 70 * DAY),
        rev("gato", "cat", 4, 120 * DAY),
    ];
    let (deck, aggs) = fold(&encs, &[], &revs);

    let (mature, at) = deck.maturity_changed_at("gato").expect("gato matured");
    assert!(mature, "spaced successful reviews mature a word");
    assert!(
        at > EPOCH + 40 * DAY,
        "the FIRST review is ~13 days of stability, short of the 21-day \
         line — \
         maturity cannot be dated to it"
    );
    assert_eq!(bucket_standings(&deck, &aggs)["gato"].bucket, Bucket::Known);
    assert_eq!(
        bucket_standings(&deck, &aggs)["gato"].entered_at_ms,
        Some(at)
    );
}

/// An explicit mark dates Known to the mark, not to when the word was met.
#[test]
fn marking_a_word_known_dates_the_entry_to_the_mark() {
    let encs = vec![enc("saber", EncounterContext::Bare, None, 30 * DAY)];
    let acts =
        vec![act(LearningAction::marked_known("es", "saber"), 150 * DAY)];
    let (deck, aggs) = fold(&encs, &acts, &[]);

    let standings = bucket_standings(&deck, &aggs);
    assert_eq!(standings["saber"].bucket, Bucket::Known);
    assert_eq!(standings["saber"].entered_at_ms, Some(EPOCH + 150 * DAY));
    assert!(
        !standings["saber"].entered_since(EPOCH + 160 * DAY),
        "marked 10 days earlier"
    );
}

/// Dropping OUT of Known re-enters the vocab bucket at the moment of the
/// drop, not whenever the word was last met. Without this, a lapse would
/// silently vanish from every gains row.
#[test]
fn losing_maturity_re_enters_the_vocab_bucket_at_the_lapse() {
    let mut encs = vec![enc(
        "gato",
        EncounterContext::Glossed,
        Some("cat"),
        20 * DAY,
    )];
    // A second exposure so the vocab half says WordBox underneath.
    encs.push(enc("gato", EncounterContext::Bare, None, 21 * DAY));
    let mut revs = vec![
        rev("gato", "cat", 4, 40 * DAY),
        rev("gato", "cat", 4, 70 * DAY),
        rev("gato", "cat", 4, 120 * DAY),
    ];
    let (deck, _) = fold(&encs, &[], &revs);
    assert!(
        deck.maturity_changed_at("gato").expect("matured").0,
        "precondition"
    );

    // Now fail it, hard, twice — a lapse drops stability under the line.
    revs.push(rev("gato", "cat", 1, 150 * DAY));
    revs.push(rev("gato", "cat", 1, 151 * DAY));
    let (deck, aggs) = fold(&encs, &[], &revs);

    let (mature, at) = deck
        .maturity_changed_at("gato")
        .expect("has a maturity history");
    assert!(!mature, "two Agains must drop a word out of maturity");
    let standings = bucket_standings(&deck, &aggs);
    assert_eq!(
        standings["gato"].bucket,
        Bucket::WordBox,
        "it falls back to vocab evidence"
    );
    assert_eq!(
        standings["gato"].entered_at_ms,
        Some(at),
        "it re-entered the box when it lapsed, not when it was last met on \
             day 21"
    );
}

/// A word reviewed into maturity with no vocab evidence at all must still
/// appear. `aggs` does not list it, so a naive join would lose a word the
/// user demonstrably knows.
#[test]
fn a_word_known_only_from_reviews_still_has_a_standing() {
    let revs = vec![
        rev("libro", "book", 4, 40 * DAY),
        rev("libro", "book", 4, 70 * DAY),
        rev("libro", "book", 4, 120 * DAY),
    ];
    let (deck, aggs) = fold(&[], &[], &revs);
    assert!(
        !aggs.contains_key("libro"),
        "no encounters, no actions — no vocab evidence"
    );

    let standings = bucket_standings(&deck, &aggs);
    assert_eq!(standings["libro"].bucket, Bucket::Known);
    assert!(
        standings["libro"].entered_at_ms.is_some(),
        "and it is dated"
    );
}

/// The delta path must reach the same entry instants as a full fold, or a
/// cached projection reports different progress than a rebuilt one.
#[test]
fn a_delta_fold_reaches_the_same_entry_instants() {
    let (encs, acts, revs) = history();
    let (full_deck, full_aggs) = fold(&encs, &acts, &revs);

    // Split mid-history, in order — the delta path's precondition.
    let split = EPOCH + 100 * DAY;
    let (e1, e2): (Vec<_>, Vec<_>) =
        encs.iter().cloned().partition(|e| e.occurred_at_ms < split);
    let (a1, a2): (Vec<_>, Vec<_>) =
        acts.iter().cloned().partition(|a| a.occurred_at_ms < split);
    let (r1, r2): (Vec<_>, Vec<_>) =
        revs.iter().cloned().partition(|r| r.occurred_at_ms < split);

    let (mut deck, mut aggs) = fold(&e1, &a1, &r1);
    deck.fold_more("es", &e2, &r2, DepthWeights::default(), lemma_of);
    aggregate_into(&mut aggs, "es", &e2, &a2, lemma_of);

    let delta = bucket_standings(&deck, &aggs);
    let full = bucket_standings(&full_deck, &full_aggs);
    assert_eq!(delta.len(), full.len(), "same lemmas");
    for (lemma, expected) in &full {
        assert_eq!(delta.get(lemma), Some(expected), "standing for {lemma}");
    }
}

/// The combination rule, on its inputs alone — the cases a history-level
/// test reaches only by accident.
#[test]
fn the_combination_rule_picks_the_right_edge() {
    // Mature only: Known, dated by maturity.
    assert_eq!(
        standing(Bucket::WordBox, Some(10), Some((true, 50))),
        BucketStanding {
            bucket: Bucket::Known,
            entered_at_ms: Some(50)
        }
    );
    // Both roads Known: the run began at whichever arrived first.
    assert_eq!(
        standing(Bucket::Known, Some(10), Some((true, 50))),
        BucketStanding {
            bucket: Bucket::Known,
            entered_at_ms: Some(10)
        }
    );
    assert_eq!(
        standing(Bucket::Known, Some(80), Some((true, 50))),
        BucketStanding {
            bucket: Bucket::Known,
            entered_at_ms: Some(50)
        }
    );
    // Lapsed out of maturity: the vocab bucket resumed at the later edge.
    assert_eq!(
        standing(Bucket::WordBox, Some(10), Some((false, 90))),
        BucketStanding {
            bucket: Bucket::WordBox,
            entered_at_ms: Some(90)
        }
    );
    // Never mature: the vocab half is the whole story.
    assert_eq!(
        standing(Bucket::New, Some(10), None),
        BucketStanding {
            bucket: Bucket::New,
            entered_at_ms: Some(10)
        }
    );
}

/// The guard's other half, and the reason `savi-cloud`'s delta path now
/// checks ACTIONS for ordering too.
///
/// Before entry instants, the vocab accumulators were pure max/min/count/
/// set — genuinely order-free, so a backdated action could be folded in
/// last with no consequence, and the guard deliberately exempted them.
/// `bucket_since_ms` is a transition, and transitions are not order-free.
///
/// This test asserts the DIVERGENCE. If it ever starts failing, the delta
/// path could stop checking actions — but until then the exemption would
/// silently misdate every word marked known by a catching-up device.
#[test]
fn a_backdated_action_folded_late_misdates_the_entry() {
    let early = act(LearningAction::marked_known("es", "saber"), 50 * DAY);
    let late = act(LearningAction::marked_known("es", "saber"), 200 * DAY);

    // In order: Known arrives on day 50 and never leaves.
    let mut full = HashMap::new();
    aggregate_into(
        &mut full,
        "es",
        &[],
        &[early.clone(), late.clone()],
        lemma_of,
    );
    assert_eq!(full["saber"].bucket_since_ms, Some(EPOCH + 50 * DAY));

    // Out of order: the day-50 mark applied AFTER the day-200 one moves no
    // max and so records no transition — leaving the entry dated 200.
    let mut delta = HashMap::new();
    aggregate_into(&mut delta, "es", &[], &[late], lemma_of);
    aggregate_into(&mut delta, "es", &[], &[early], lemma_of);

    assert_eq!(
        delta["saber"].bucket(),
        full["saber"].bucket(),
        "the BUCKET is order-free"
    );
    assert_ne!(
        delta["saber"].bucket_since_ms, full["saber"].bucket_since_ms,
        "if this ever passes, actions no longer need the delta path's \
             ordering guard"
    );
}

/// A projection restored from rows written before entry tracking existed
/// carries no instant. It must read as "entered long ago" — a gains row
/// that INVENTS progress is worse than one that misses some.
#[test]
fn an_undated_standing_is_never_counted_as_a_gain() {
    let undated = BucketStanding {
        bucket: Bucket::Known,
        entered_at_ms: None,
    };
    assert!(
        !undated.entered_since(i64::MIN),
        "never a gain, at any window"
    );
}
