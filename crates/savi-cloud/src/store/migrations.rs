/// Every Postgres migration, in apply order: `(filename, SQL)`.
///
/// The SQL is embedded at COMPILE time — the deployed container has no
/// `migrations/` directory — so a file that exists on disk but is missing from
/// this list simply never runs. That failure is silent and only shows up in
/// production as "relation does not exist" on the first request that touches
/// the new table. `all_migration_files_are_embedded` guards it.
///
/// Deliberately one list rather than a sequence of `include_str!` calls inside
/// `migrate`: a second list would need the same guarding, and two lists drift.
///
/// Gated because the only non-test consumer is the postgres store: without
/// this, a default `cargo check` calls it dead code, and acting on that
/// warning would silently break the deployed image, which builds
/// `--features postgres`.
#[cfg(any(feature = "postgres", test))]
pub(super) const MIGRATIONS: &[(&str, &str)] = &[
    (
        "0001_init.sql",
        include_str!("../../migrations/0001_init.sql"),
    ),
    (
        "0002_drive.sql",
        include_str!("../../migrations/0002_drive.sql"),
    ),
    (
        "0003_settings_kv.sql",
        include_str!("../../migrations/0003_settings_kv.sql"),
    ),
    (
        "0004_encounters_glossed.sql",
        include_str!("../../migrations/0004_encounters_glossed.sql"),
    ),
    (
        "0005_engagement_sessions.sql",
        include_str!("../../migrations/0005_engagement_sessions.sql"),
    ),
    (
        "0006_show_posters.sql",
        include_str!("../../migrations/0006_show_posters.sql"),
    ),
    // SV-20 authored this as 0005, colliding with SV-21's engagement_sessions —
    // the two branches never saw each other. Renumbered on merge, which is safe
    // because every migration here is idempotent — a rename before a database
    // has recorded the old name under the `schema_migrations` ledger (see
    // `migrate`, below) just applies it once under the new one instead.
    (
        "0007_review.sql",
        include_str!("../../migrations/0007_review.sql"),
    ),
    (
        "0008_show_selector.sql",
        include_str!("../../migrations/0008_show_selector.sql"),
    ),
    (
        "0009_simulation_seeded.sql",
        include_str!("../../migrations/0009_simulation_seeded.sql"),
    ),
    (
        "0010_simulation_glossing_identity.sql",
        include_str!("../../migrations/0010_simulation_glossing_identity.sql"),
    ),
    (
        "0011_engagement_speech.sql",
        include_str!("../../migrations/0011_engagement_speech.sql"),
    ),
    (
        "0012_subtitle_uploads.sql",
        include_str!("../../migrations/0012_subtitle_uploads.sql"),
    ),
    // Replaces the original 0013, which ADDed these columns (the short-lived
    // v0.37.0 recall-delta headline) — see the migration file's comment.
    (
        "0013_drop_simulation_recall_deltas.sql",
        include_str!("../../migrations/0013_drop_simulation_recall_deltas.sql"),
    ),
    // The materialised Level-2 projection (SV-26). A cache: both tables are
    // derivable from the event log and safe to TRUNCATE.
    (
        "0014_lemma_state.sql",
        include_str!("../../migrations/0014_lemma_state.sql"),
    ),
    // Replaces 0014's JSONB columns with real relational structure. Safe to
    // drop-and-recreate: these tables are a cache, rebuilt from the log.
    (
        "0015_lemma_state_normalized.sql",
        include_str!("../../migrations/0015_lemma_state_normalized.sql"),
    ),
    // Bucket-ENTRY instants, so "words gained since T" stops needing the whole
    // event log at four past cutoffs.
    (
        "0016_lemma_state_bucket_entries.sql",
        include_str!("../../migrations/0016_lemma_state_bucket_entries.sql"),
    ),
    // A form may keep several example lines, so lemma_form's key moves off
    // `surface` onto `position` (SV-40). No data change — see the file.
    (
        "0017_lemma_form_multiple_lines.sql",
        include_str!("../../migrations/0017_lemma_form_multiple_lines.sql"),
    ),
    // How a reviewed card was chosen (SV-23): the exploration slice is only
    // useful if its ratings can be told apart from the ones the scheduler
    // picked using the beliefs under test.
    (
        "0018_review_selection.sql",
        include_str!("../../migrations/0018_review_selection.sql"),
    ),
    // How long a hover label was actually READ (2026-08-18) — the measurement
    // that lets Level 2 read a held reveal as a partial "Again" without
    // re-reading every accidental cursor crossing in the existing log as one.
    (
        "0019_hover_dwell.sql",
        include_str!("../../migrations/0019_hover_dwell.sql"),
    ),
    // Films join the watchlist (SV-48): a `media_type` discriminator joins
    // the identity, and `season_number` — meaningless for a film — becomes
    // nullable. See the file for why the identity moves from a UNIQUE
    // constraint to a COALESCE-backed index.
    (
        "0020_media_simulations.sql",
        include_str!("../../migrations/0020_media_simulations.sql"),
    ),
    (
        "0021_targets.sql",
        include_str!("../../migrations/0021_targets.sql"),
    ),
    (
        "0022_watch_review.sql",
        include_str!("../../migrations/0022_watch_review.sql"),
    ),
    (
        "0023_watch_review_context.sql",
        include_str!("../../migrations/0023_watch_review_context.sql"),
    ),
    (
        "0024_watch_review_actions.sql",
        include_str!("../../migrations/0024_watch_review_actions.sql"),
    ),
    (
        "0025_watch_review_known.sql",
        include_str!("../../migrations/0025_watch_review_known.sql"),
    ),
    // Per-episode resume points (SV-59 follow-up): mutable LWW, not events.
    (
        "0026_playback_positions.sql",
        include_str!("../../migrations/0026_playback_positions.sql"),
    ),
    // SV-10's four were authored as 0021–0024 and collided with SV-49's
    // 0021–0025 — the two branches never saw each other. Renumbered on rebase,
    // as 0005 → 0007 was: every one is `IF NOT EXISTS` DDL, so a database that
    // recorded the old name in `schema_migrations` just applies it once more,
    // harmlessly, under the new one. Shifted by one again when main's SV-59
    // took 0026 for playback positions: 0026–0032 became 0027–0033.
    //
    // Bring-your-own LLM keys (SV-10): a marker for rows whose `key_value` is
    // ciphertext. Additive with a DEFAULT, so an older cloud reads a migrated
    // database unchanged.
    (
        "0026_review_pipeline.sql",
        include_str!("../../migrations/0026_review_pipeline.sql"),
    ),
    (
        "0027_api_keys_sealed.sql",
        include_str!("../../migrations/0027_api_keys_sealed.sql"),
    ),
    // Which model a user's own provider key is spent on (SV-10). Nullable, so
    // "my billing, savi's model choice" is the default posture.
    (
        "0027_review_knowledge_revision.sql",
        include_str!("../../migrations/0027_review_knowledge_revision.sql"),
    ),
    (
        "0028_api_keys_model.sql",
        include_str!("../../migrations/0028_api_keys_model.sql"),
    ),
    // Saved situation-practice scenes (SV-10). Metadata only — the transcript
    // lives in object storage; see the file for why this is not an event table.
    (
        "0028_review_word_corrections.sql",
        include_str!("../../migrations/0028_review_word_corrections.sql"),
    ),
    (
        "0029_chat_sessions.sql",
        include_str!("../../migrations/0029_chat_sessions.sql"),
    ),
    // Per-turn transcript objects (SV-10).
    (
        "0029_review_worker_health.sql",
        include_str!("../../migrations/0029_review_worker_health.sql"),
    ),
    (
        "0030_chat_session_parts.sql",
        include_str!("../../migrations/0030_chat_session_parts.sql"),
    ),
    (
        "0030_review_content_manifests.sql",
        include_str!("../../migrations/0030_review_content_manifests.sql"),
    ),
    (
        "0031_review_analysis_budget.sql",
        include_str!("../../migrations/0031_review_analysis_budget.sql"),
    ),
    (
        "0031_rls_chat_sessions_api_keys.sql",
        include_str!("../../migrations/0031_rls_chat_sessions_api_keys.sql"),
    ),
    (
        "0032_chat_session_tombstones.sql",
        include_str!("../../migrations/0032_chat_session_tombstones.sql"),
    ),
    (
        "0033_lemma_scene_lapse.sql",
        include_str!("../../migrations/0033_lemma_scene_lapse.sql"),
    ),
    (
        "0034_reading_documents.sql",
        include_str!("../../migrations/0034_reading_documents.sql"),
    ),
    (
        "0034_review_view_revision.sql",
        include_str!("../../migrations/0034_review_view_revision.sql"),
    ),
    (
        "0035_reading_review_sources.sql",
        include_str!("../../migrations/0035_reading_review_sources.sql"),
    ),
    (
        "0035_watch_review_shelf.sql",
        include_str!("../../migrations/0035_watch_review_shelf.sql"),
    ),
    (
        "0036_drop_legacy_shelf_dirty.sql",
        include_str!("../../migrations/0036_drop_legacy_shelf_dirty.sql"),
    ),
    (
        "0036_review_job_read_model.sql",
        include_str!("../../migrations/0036_review_job_read_model.sql"),
    ),
    (
        "0037_watch_review_shelf_pending.sql",
        include_str!("../../migrations/0037_watch_review_shelf_pending.sql"),
    ),
    (
        "0038_watch_review_shelf_episode.sql",
        include_str!("../../migrations/0038_watch_review_shelf_episode.sql"),
    ),
    (
        "0039_watch_review_shelf_known.sql",
        include_str!("../../migrations/0039_watch_review_shelf_known.sql"),
    ),
    (
        "0040_watch_review_actions_item_seq.sql",
        include_str!("../../migrations/0040_watch_review_actions_item_seq.sql"),
    ),
    (
        "0041_review_index_json.sql",
        include_str!("../../migrations/0041_review_index_json.sql"),
    ),
    (
        "0042_review_point.sql",
        include_str!("../../migrations/0042_review_point.sql"),
    ),
    (
        "0043_review_source_text.sql",
        include_str!("../../migrations/0043_review_source_text.sql"),
    ),
    (
        "0044_review_reading_sources.sql",
        include_str!("../../migrations/0044_review_reading_sources.sql"),
    ),
    (
        "0045_episode_recall.sql",
        include_str!("../../migrations/0045_episode_recall.sql"),
    ),
    (
        "0046_watch_review_pending_bookmarks.sql",
        include_str!(
            "../../migrations/0046_watch_review_pending_bookmarks.sql"
        ),
    ),
    (
        "0047_word_history.sql",
        include_str!("../../migrations/0047_word_history.sql"),
    ),
];
