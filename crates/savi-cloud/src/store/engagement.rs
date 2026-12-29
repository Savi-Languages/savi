use super::{BTreeMap, EngagementSession};

/// Collapse sessions to one synthetic row per `(bucket, kind, source)`, summing
/// the additive fields. The reference implementation of the grouping the
/// Postgres store pushes into SQL — and what the in-memory store uses directly,
/// so the two backends cannot disagree about the shape.
///
/// `speaking_ms` / `spoken_token_count` stay both-or-neither: `sanitize` drops
/// a lone half, and downstream code relies on that. A group contributes speech
/// only if at least one member had it.
pub fn roll_up_sessions(
    sessions: &[EngagementSession],
    bucket_ms: i64,
) -> Vec<EngagementSession> {
    use std::collections::BTreeMap;
    let mut groups: BTreeMap<(i64, String, Option<String>), EngagementSession> =
        BTreeMap::new();
    for s in sessions {
        let bucket = s.started_at_ms.div_euclid(bucket_ms) * bucket_ms;
        let key = (bucket, format!("{:?}", s.kind), s.source.clone());
        match groups.get_mut(&key) {
            Some(acc) => {
                acc.engaged_ms += s.engaged_ms;
                // Keep the widest span the group covers; nothing reads it in
                // the stats projection, but a truthful row beats a stale one.
                acc.ended_at_ms = acc.ended_at_ms.max(s.ended_at_ms);
                if let (Some(ms), Some(tok)) =
                    (s.speaking_ms, s.spoken_token_count)
                {
                    acc.speaking_ms = Some(acc.speaking_ms.unwrap_or(0) + ms);
                    acc.spoken_token_count =
                        Some(acc.spoken_token_count.unwrap_or(0) + tok);
                }
            }
            None => {
                let mut acc = s.clone();
                // Pin to the bucket start so `bucket_over` lands it in exactly
                // the bucket it was grouped under.
                acc.started_at_ms = bucket;
                // Fields that do NOT aggregate are cleared rather than
                // inherited from whichever member happened to be first. A
                // group can span sessions recorded in different timezones and
                // gloss modes, so carrying one member's value would be
                // arbitrary — and the Postgres path, which rebuilds rows from
                // the grouped columns, cannot carry them at all. Clearing both
                // keeps the two backends identical instead of accidentally
                // divergent on a field nothing currently reads.
                acc.tz_offset_min = 0;
                acc.gloss_mode = None;
                groups.insert(key, acc);
            }
        }
    }
    groups.into_values().collect()
}

/// A prefix match — but against the app's REAL reverse-DNS id. An iPad app
/// running on Apple silicon carries a `maccatalyst.` wrapper
/// (`maccatalyst.com.rosettastone.totale.companionhd`), and the stats UI's
/// pretty-printer happens to hide that wrapper — so the user reads
/// "…Rosettastone Totale Companionhd", lists `com.rosettastone` exactly as the
/// settings help suggests, and the raw prefix test silently never matched.
///
/// Lives here rather than in `routes` because it is ALSO the reference
/// semantics for [`Store::deliberate_ambient_sessions`] — the SQL that filter
/// pushes into Postgres mirrors this function, and keeping them in one module
/// is what keeps them one rule.
pub fn is_deliberate_bundle(bundle: &str, deliberate: &[String]) -> bool {
    let unwrapped = bundle.strip_prefix("maccatalyst.").unwrap_or(bundle);
    deliberate.iter().any(|app| {
        bundle.starts_with(app.as_str()) || unwrapped.starts_with(app.as_str())
    })
}

/// The `source` prefix test behind
/// [`Store::sessions_rolled_up_by_source_prefix`] — case-sensitive, like the
/// SQL's `starts_with`. A session with no source never matches.
pub(super) fn source_has_prefix(s: &EngagementSession, prefix: &str) -> bool {
    s.source
        .as_deref()
        .is_some_and(|source| source.starts_with(prefix))
}

/// Row predicate for [`Store::deliberate_ambient_sessions`]: an `ambient:`
/// source whose bundle matches one of the (already-lowercased) deliberate
/// apps. Deliberately says nothing about `kind` — see the trait method's doc.
pub(super) fn session_is_deliberate_ambient(
    s: &EngagementSession,
    bundles: &[String],
) -> bool {
    s.source
        .as_deref()
        .and_then(|src| src.strip_prefix("ambient:"))
        .is_some_and(|bundle| {
            is_deliberate_bundle(&bundle.to_ascii_lowercase(), bundles)
        })
}
