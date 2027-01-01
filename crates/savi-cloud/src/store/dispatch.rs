//! Bridge the flat Store contract to ordinary backend functions.
//!
//! The implementations are emitted as whole items so async_trait can see
//! every method. Only the route to each function is specified here.
use super::*;
use crate::{reading, review_pipeline as review, watch_review as watch};
use anyhow::Result;
use serde_json::Value as Json;

macro_rules! impl_store_backends {
    (
        both {
            $(
                $memory:ident, $postgres:ident {
                    $(
                        $method:ident($($arg:ident: $ty:ty),* $(,)?)
                            -> $result:ty;
                    )*
                }
            )*
        }
        postgres_only {
            $(
                $pg_only:ident {
                    $(
                        $extra:ident($($extra_arg:ident: $extra_ty:ty),* $(,)?)
                            -> $extra_result:ty;
                    )*
                }
            )*
        }
    ) => {
        #[async_trait::async_trait]
        impl Store for InMemoryStore {
            $($(
                async fn $method(&self $(, $arg: $ty)*) -> $result {
                    $memory::$method(self $(, $arg)*).await
                }
            )*)*
        }

        #[cfg(feature = "postgres")]
        #[async_trait::async_trait]
        impl Store for PgStore {
            $($(
                async fn $method(&self $(, $arg: $ty)*) -> $result {
                    pg::$postgres::$method(self $(, $arg)*).await
                }
            )*)*
            $($(
                async fn $extra(
                    &self $(, $extra_arg: $extra_ty)*
                ) -> $extra_result {
                    pg::$pg_only::$extra(self $(, $extra_arg)*).await
                }
            )*)*
        }
    };
}

impl_store_backends! {
    both {
        memory_reading, postgres_reading {
            reading_list(user: &str) -> Result<Vec<reading::Summary>>;
            reading_get(
                user: &str,
                id: &str,
            ) -> Result<Option<reading::Record>>;
            reading_create(
                user: &str,
                record: reading::Record,
            ) -> Result<(reading::Record, bool)>;
            reading_update(
                user: &str,
                id: &str,
                version: i64,
                progress: reading::Progress,
            ) -> Result<Option<reading::Record>>;
        }
        memory_review_jobs, postgres_review_history {
            review_recent(user: &str) -> Result<Vec<Json>>;
        }
        memory_review_history, postgres_review_history {
            review_reconcile(job: &review::Job) -> Result<()>;
            review_provider_run(
                job: &review::Job,
                run: review::brainbase::Run,
            ) -> Result<bool>;
            review_revision(user: &str) -> Result<i64>;
            review_profile(user: &str) -> Result<Json>;
            review_ingest_reading(now: i64) -> Result<bool>;
            review_view_revision(user: &str) -> Result<String>;
            review_progress(user: &str) -> Result<Vec<Json>>;
            review_retry_failed(user: &str) -> Result<u64>;
            review_retry(user: &str, id: &str) -> Result<bool>;
        }
        memory_review_knowledge, postgres_review_knowledge {
            review_all_knowledge(user: &str) -> Result<Vec<review::Knowledge>>;
            review_knowledge(
                user: &str,
                forms: &[String],
            ) -> Result<Vec<review::Knowledge>>;
            review_import(
                user: &str,
                records: Vec<review::Knowledge>,
            ) -> Result<bool>;
            review_publish(
                user: &str,
                id: &str,
                now: i64,
            ) -> Result<Vec<watch::WatchItem>>;
        }
        memory_review_content, postgres_review_history {
            review_imported(user: &str) -> Result<bool>;
        }
        memory_review_jobs, postgres_review_jobs {
            review_enqueue(job: review::Job) -> Result<String>;
            review_reserve_analysis(
                job: &review::Job,
                now: i64,
                account_limit: i64,
                global_limit: i64,
            ) -> Result<bool>;
            review_cue_job(
                user: &str,
                cue: &review::Job,
            ) -> Result<Option<review::Job>>;
            review_job(user: &str, id: &str) -> Result<Option<review::Job>>;
            review_claim(
                now: i64,
                lease_ms: i64,
                interested_only: bool,
            ) -> Result<Option<review::Job>>;
            review_finish(
                job: &review::Job,
                analysis: Option<review::Analysis>,
                error: Option<String>,
                now: i64,
            ) -> Result<bool>;
        }
        memory_review_content, postgres_review_content {
            review_worker_heartbeat(now: i64) -> Result<()>;
            review_commit_content(
                user: &str,
                commit: &review::content::ContentCommit,
            ) -> Result<Option<review::content::Manifest>>;
            review_content(
                user: &str,
                source: &str,
            ) -> Result<Option<review::content::Manifest>>;
            review_worker_seen() -> Result<Option<i64>>;
        }
        memory_watch_review, postgres_watch_queries {
            watch_context_get(user: &str, key: &str) -> Result<Option<String>>;
            watch_context_put(
                user: &str,
                key: &str,
                payload: &str,
            ) -> Result<()>;
            watch_context_compare_and_set(
                user: &str,
                key: &str,
                previous: Option<&str>,
                payload: &str,
            ) -> Result<bool>;
            watch_context_existing_keys(
                user: &str,
                keys: &[String],
            ) -> Result<HashSet<String>>;
            watch_context_recent(user: &str) -> Result<Vec<String>>;
            saved_review_items(user: &str) -> Result<Vec<watch::WatchItem>>;
            known_review_items(user: &str) -> Result<Vec<watch::WatchItem>>;
            watch_review_list(user: &str) -> Result<Vec<watch::WatchItem>>;
            watch_review_scoped(
                user: &str,
                scope: watch::ReviewScope<'_>,
            ) -> Result<Vec<watch::WatchItem>>;
            watch_review_is_bookmark(user: &str, id: &str) -> Result<bool>;
            watch_review_untimed_candidates(
                user: &str,
                lang: &str,
                episode: &str,
            ) -> Result<Vec<watch::WatchItem>>;
            watch_review_save(
                user: &str,
                item: watch::WatchItem,
            ) -> Result<watch::WatchItem>;
        }
        memory_watch_review, postgres_watch_actions {
            watch_review_action_with_history(
                user: &str,
                action: watch::WatchAction,
                daily_limit: usize,
                history: Option<watch::HistoryPrompt>,
            ) -> Result<Option<watch::WatchItem>>;
        }
        memory_targets, postgres_watch_actions {
            target_feedback(
                user: &str,
                lang: &str,
                tmdb: i64,
            ) -> Result<Vec<LearningAction>>;
            target_season_profiles(
                prefix: &str,
            ) -> Result<Vec<(String, String)>>;
            target_profile_get(key: &str) -> Result<Option<String>>;
            target_profile_put(key: &str, payload: &str) -> Result<()>;
            target_pick_get(user: &str, key: &str) -> Result<Option<String>>;
            target_pick_put(user: &str, key: &str, payload: &str) -> Result<()>;
        }
        memory_events, postgres_ingest {
            ingest(user_id: &str, batch: EventBatch) -> Result<PushResponse>;
        }
        memory_history, postgres_history {
            history_checks(
                user: &str,
                lang: &str,
                term: &str,
            ) -> Result<Vec<watch::LineCheck>>;
            pending_history_forms(
                user: &str,
                lang: &str,
            ) -> Result<Vec<String>>;
            index_history_forms(
                user: &str,
                lang: &str,
                forms: Vec<(String, Option<String>)>,
            ) -> Result<()>;
            history_cutoff(
                user: &str,
                lang: &str,
                term: &str,
                clear: Option<i64>,
            ) -> Result<Option<i64>>;
            word_history(
                user: &str,
                lang: &str,
                term: &str,
            ) -> Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)>;
        }
        memory_events, postgres_stream_queries {
            streams(user_id: &str, lang: &str) -> Result<Streams>;
            streams_since(
                user_id: &str,
                lang: &str,
                after_seq: i64,
            ) -> Result<StreamDelta>;
            event_watermark(
                user_id: &str,
                lang: &str,
            ) -> Result<(Option<i64>, i64)>;
            reviewed_lemmas_since(
                user_id: &str,
                lang: &str,
                since_ms: i64,
            ) -> Result<Vec<String>>;
            scene_practice_surfaces_since(
                user_id: &str,
                lang: &str,
                since_ms: i64,
            ) -> Result<Vec<String>>;
        }
        memory_events, postgres_snapshot_read {
            lemma_state_load(
                user_id: &str,
                lang: &str,
                projection_version: i32,
            ) -> Result<Option<PersistedProjection>>;
        }
        memory_events, postgres_snapshot_write {
            lemma_state_save(
                user_id: &str,
                lang: &str,
                projection: &PersistedProjection,
                projection_version: i32,
            ) -> Result<SnapshotSave>;
        }
        memory_events, postgres_engagement {
            reader_counts(
                user_id:&str,
                from_ms:i64,
                to_ms:i64,
            ) -> Result<Vec<(i64,i64)>>;
            sessions_rolled_up(
                user_id: &str,
                lang: Option<&str>,
                from_ms: i64,
                to_ms: i64,
                bucket_ms: i64,
            ) -> Result<Vec<EngagementSession>>;
            sessions_rolled_up_by_source_prefix(
                user_id: &str,
                lang: Option<&str>,
                from_ms: i64,
                to_ms: i64,
                bucket_ms: i64,
                source_prefix: &str,
            ) -> Result<Vec<EngagementSession>>;
            sessions(
                user_id: &str,
                lang: Option<&str>,
                from_ms: i64,
                to_ms: i64,
            ) -> Result<Vec<EngagementSession>>;
            deliberate_ambient_sessions(
                user_id: &str,
                lang: Option<&str>,
                from_ms: i64,
                to_ms: i64,
                bundles: &[String],
            ) -> Result<Vec<EngagementSession>>;
        }
        memory_accounts, postgres_preferences {
            settings(user_id: &str) -> Result<BTreeMap<String, SettingRow>>;
            write_setting(
                user_id: &str,
                key: &str,
                value: Json,
                updated_at_ms: i64,
                expected_version: Option<i64>,
            ) -> Result<Option<SettingRow>>;
            recall(
                user: &str,
                key: &str,
                slot: i16,
                record: Option<&str>,
            ) -> Result<Vec<String>>;
            playback_position(
                user_id: &str,
                episode_key: &str,
            ) -> Result<Option<PlaybackPositionRow>>;
            put_playback_position(
                user_id: &str,
                episode_key: &str,
                row: PlaybackPositionRow,
            ) -> Result<PlaybackPositionRow>;
        }
        memory_accounts, postgres_accounts {
            drive_token_get(user_id: &str) -> Result<Option<DriveTokenRow>>;
            drive_token_put(
                user_id: &str,
                refresh_token_enc: Vec<u8>,
                google_email: Option<String>,
                scope: &str,
                now_ms: i64,
            ) -> Result<()>;
            drive_token_confirm(user_id: &str) -> Result<Option<DriveTokenRow>>;
            drive_token_delete(user_id: &str) -> Result<()>;
            oauth_state_put(
                state: &str,
                user_id: &str,
                pkce_verifier: &str,
                now_ms: i64,
            ) -> Result<()>;
            oauth_state_take(state: &str) -> Result<Option<OauthStateRow>>;
            poster_get(show_key: &str) -> Result<Option<PosterRow>>;
            poster_put(row: PosterRow) -> Result<()>;
            api_keys(
                user_id: &str,
                provider: Option<&str>,
            ) -> Result<Vec<ApiKeyRow>>;
            api_key_put(
                user_id: &str,
                row: ApiKeyRow,
                caps: KeyCaps,
            ) -> Result<bool>;
            api_key_delete(user_id: &str, id: &str) -> Result<bool>;
            api_key_mark_exhausted(
                user_id: &str,
                id: &str,
                until_ms: i64,
            ) -> Result<()>;
        }
        memory_chat, postgres_chat {
            chat_session_put(
                user_id: &str,
                row: ChatSessionRow,
            ) -> Result<ChatWrite<()>>;
            chat_session_append(
                user_id: &str,
                id: &str,
                turn: ChatTurnUpdate,
            ) -> Result<ChatWrite<ChatSessionRow>>;
            chat_sessions(
                user_id: &str,
                lang: Option<&str>,
            ) -> Result<Vec<ChatSessionRow>>;
            chat_session(
                user_id: &str,
                id: &str,
            ) -> Result<Option<ChatSessionRow>>;
            chat_session_tombstone(
                user_id: &str,
                id: &str,
                at_ms: i64,
            ) -> Result<Option<ChatSessionRow>>;
        }
        memory_media, postgres_media {
            subtitle_upload_put(
                user_id: &str,
                row: SubtitleUploadRow,
            ) -> Result<()>;
            subtitle_upload_get(
                user_id: &str,
                lang: &str,
                tmdb_id: i64,
                season_number: i32,
                episode_number: i32,
            ) -> Result<Option<SubtitleUploadRow>>;
            simulation_put(
                user_id: &str,
                row: ShowSimulationRow,
                genres: &[String],
                gains: &[SimGainRow],
            ) -> Result<()>;
            simulations(
                user_id: &str,
                lang: &str,
            ) -> Result<Vec<(ShowSimulationRow, Vec<String>)>>;
            simulation_get(user_id: &str, id: &str) -> Result<SavedSimulation>;
            simulation_delete(user_id: &str, id: &str) -> Result<bool>;
        }
    }
    postgres_only {
        postgres_reading {
            reading_summary(
                user: &str,
                id: &str,
            ) -> Result<Option<reading::Summary>>;
            reading_checkpoint(
                user: &str,
                prior: reading::Summary,
                progress: reading::Progress,
            ) -> Result<Option<reading::Summary>>;
        }
        postgres_watch_queries {
            watch_review_browse(
                user: &str,
                query: &crate::watch_shelf::BrowseQuery,
                now: i64,
            ) -> Result<crate::watch_shelf::Page>;
        }
    }
}
