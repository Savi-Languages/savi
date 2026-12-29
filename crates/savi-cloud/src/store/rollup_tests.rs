use super::*;
use savi_core::engagement::{
    bucket_over, speech_over, top_sources_over, totals_over, ActivityKind,
    DEFAULT_BUCKET_MS,
};

const T0: i64 = 1_753_189_200_000; // a 15-minute bucket boundary in UTC

fn session(
    kind: ActivityKind,
    source: &str,
    at: i64,
    engaged_ms: i64,
    speech: Option<(i64, i64)>,
) -> EngagementSession {
    let mut s = EngagementSession::new(
        kind,
        "es",
        engaged_ms,
        Some(source.to_string()),
    );
    s.started_at_ms = T0 + at;
    s.ended_at_ms = s.started_at_ms + engaged_ms;
    if let Some((ms, tokens)) = speech {
        s.speaking_ms = Some(ms);
        s.spoken_token_count = Some(tokens);
    }
    s
}

/// Several sessions sharing a bucket, several sharing a bucket but NOT a
/// source, and one in a later bucket — the shapes the grouping has to keep
/// apart.
fn history() -> Vec<EngagementSession> {
    vec![
        session(
            ActivityKind::Watch,
            "watch:ep1",
            0,
            60_000,
            Some((30_000, 90)),
        ),
        session(
            ActivityKind::Watch,
            "watch:ep1",
            60_000,
            45_000,
            Some((20_000, 60)),
        ),
        session(
            ActivityKind::Ambient,
            "ambient:com.spotify",
            120_000,
            30_000,
            None,
        ),
        session(
            ActivityKind::Watch,
            "watch:ep2",
            180_000,
            15_000,
            Some((5_000, 10)),
        ),
        session(
            ActivityKind::Relisten,
            "relisten:ep1",
            30 * 60_000,
            90_000,
            None,
        ),
    ]
}

/// The property the whole optimisation rests on: every stats fold must give
/// the same answer over grouped rows as over the rows they replace. If this
/// drifts, the chart silently changes shape.
#[test]
fn rolled_up_sessions_fold_identically_to_the_rows_they_replace() {
    let raw = history();
    let rolled = roll_up_sessions(&raw, DEFAULT_BUCKET_MS);

    assert!(
        rolled.len() < raw.len(),
        "the grouping must actually collapse rows"
    );
    assert_eq!(
        bucket_over(&raw, DEFAULT_BUCKET_MS),
        bucket_over(&rolled, DEFAULT_BUCKET_MS)
    );
    assert_eq!(totals_over(&raw), totals_over(&rolled));
    assert_eq!(speech_over(&raw), speech_over(&rolled));
    assert_eq!(top_sources_over(&raw), top_sources_over(&rolled));
}

/// `source` must stay in the grain. The stats read re-projects `ambient`
/// sessions by app name at READ time (the `deliberateApps` setting), so
/// collapsing two apps into one row would bake in a `kind` that is meant to
/// stay re-derivable — and silently break that setting on history.
#[test]
fn two_apps_in_one_bucket_stay_separable() {
    let raw = vec![
        session(
            ActivityKind::Ambient,
            "ambient:com.spotify",
            0,
            60_000,
            None,
        ),
        session(
            ActivityKind::Ambient,
            "ambient:com.anki",
            60_000,
            30_000,
            None,
        ),
    ];
    let rolled = roll_up_sessions(&raw, DEFAULT_BUCKET_MS);

    assert_eq!(
        rolled.len(),
        2,
        "same bucket + same kind, different app: must not merge"
    );
    assert_eq!(top_sources_over(&raw), top_sources_over(&rolled));
}

/// A group where nobody measured speech must stay ABSENT, not become zero —
/// `sanitize` drops a lone half and downstream code reads absence as "no
/// data", never as 0 WPM.
#[test]
fn a_group_with_no_speech_data_reports_none_not_zero() {
    let raw = vec![session(
        ActivityKind::Ambient,
        "ambient:com.spotify",
        0,
        60_000,
        None,
    )];
    let rolled = roll_up_sessions(&raw, DEFAULT_BUCKET_MS);

    assert_eq!(rolled[0].speaking_ms, None);
    assert_eq!(rolled[0].spoken_token_count, None);
}

/// Bucketing must FLOOR, not truncate toward zero.
///
/// savi-core says this twice: `/` would fold the last bucket of 1969 into
/// the first of 1970. The Rust path uses `div_euclid`; the Postgres path
/// shipped with plain `/` and therefore disagreed on exactly that case.
/// Pinned here because the SQL half cannot be tested without a database,
/// so this is the only guard the default suite can offer.
#[test]
fn a_pre_epoch_instant_floors_like_savi_core() {
    // inside the last bucket of 1969
    let before_epoch = -DEFAULT_BUCKET_MS / 2;
    let mut s =
        EngagementSession::new(ActivityKind::Ambient, "es", 1_000, None);
    s.started_at_ms = before_epoch;
    s.ended_at_ms = before_epoch + 1_000;

    let rolled = roll_up_sessions(&[s], DEFAULT_BUCKET_MS);

    assert_eq!(
        rolled[0].started_at_ms,
        before_epoch.div_euclid(DEFAULT_BUCKET_MS) * DEFAULT_BUCKET_MS,
        "must floor: truncation toward zero would land it in the 1970 \
             bucket"
    );
    assert!(
        rolled[0].started_at_ms < 0,
        "a pre-1970 instant stays pre-1970"
    );
}

/// Fields that do not aggregate must be cleared, not inherited from
/// whichever session sorted first — a group can span timezones, and the
/// Postgres path cannot carry them at all.
#[test]
fn non_aggregatable_fields_are_cleared_not_inherited() {
    let mut a = session(ActivityKind::Watch, "watch:ep1", 0, 60_000, None);
    a.tz_offset_min = -180;
    let mut b = session(ActivityKind::Watch, "watch:ep1", 1_000, 60_000, None);
    b.tz_offset_min = 540;

    let rolled = roll_up_sessions(&[a, b], DEFAULT_BUCKET_MS);

    assert_eq!(rolled.len(), 1);
    assert_eq!(
        rolled[0].tz_offset_min, 0,
        "no member's timezone may be presented as the group's"
    );
}

/// Grouping is per bucket width, so a coarser read collapses further while
/// still agreeing with the raw fold at that width.
#[test]
fn the_grain_follows_the_requested_bucket_width() {
    let raw = history();
    let hourly = roll_up_sessions(&raw, 3_600_000);

    assert_eq!(
        bucket_over(&raw, 3_600_000),
        bucket_over(&hourly, 3_600_000)
    );
    assert!(hourly.len() <= roll_up_sessions(&raw, DEFAULT_BUCKET_MS).len());
}
