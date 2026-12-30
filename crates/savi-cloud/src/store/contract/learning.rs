macro_rules! learning_methods {
    ($collect:ident $remaining:tt $($methods:tt)*) => {
        $collect! {
            $remaining
            $($methods)*

            async fn reading_list(
                &self,
                user: &str,
            ) -> anyhow::Result<Vec<crate::reading::Summary>>;
            async fn reading_get(
                &self,
                user: &str,
                id: &str,
            ) -> anyhow::Result<Option<crate::reading::Record>>;
            async fn reading_create(
                &self,
                user: &str,
                record: crate::reading::Record,
            ) -> anyhow::Result<(crate::reading::Record, bool)>;
            async fn reading_update(
                &self,
                user: &str,
                id: &str,
                version: i64,
                progress: crate::reading::Progress,
            ) -> anyhow::Result<Option<crate::reading::Record>>;
            async fn reading_summary(
                &self,
                user: &str,
                id: &str,
            ) -> anyhow::Result<Option<crate::reading::Summary>> {
                Ok(self.reading_get(user, id).await?.map(|r| r.summary()))
            }

            async fn reading_checkpoint(
                &self,
                user: &str,
                prior: crate::reading::Summary,
                progress: crate::reading::Progress,
            ) -> anyhow::Result<Option<crate::reading::Summary>> {
                Ok(self
                    .reading_update(user, &prior.id, prior.version, progress)
                    .await?
                    .map(|r| r.summary()))
            }
            async fn review_recent(
                &self,
                user: &str,
            ) -> anyhow::Result<Vec<serde_json::Value>>;
            async fn review_reconcile(
                &self,
                job: &crate::review_pipeline::Job,
            ) -> anyhow::Result<()>;
            async fn review_provider_run(
                &self,
                job: &crate::review_pipeline::Job,
                run: crate::review_pipeline::brainbase::Run,
            ) -> anyhow::Result<bool>;
            async fn review_revision(&self, user: &str) -> anyhow::Result<i64>;
            /// A fixed-size calibration sample; never load the full vocabulary
            /// per cue.
            async fn review_profile(
                &self,
                user: &str,
            ) -> anyhow::Result<serde_json::Value>;
            async fn review_all_knowledge(
                &self,
                user: &str,
            ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>>;
            async fn review_ingest_reading(
                &self,
                now: i64,
            ) -> anyhow::Result<bool>;
            /// Cheap revision for conditional Review reads, independent of
            /// worker progress.
            async fn review_view_revision(
                &self,
                user: &str,
            ) -> anyhow::Result<String>;
            async fn review_progress(
                &self,
                user: &str,
            ) -> anyhow::Result<Vec<serde_json::Value>>;
            async fn review_imported(&self, user: &str) -> anyhow::Result<bool>;
            async fn review_retry_failed(
                &self,
                user: &str,
            ) -> anyhow::Result<u64>;
            async fn review_retry(
                &self,
                user: &str,
                id: &str,
            ) -> anyhow::Result<bool>;
            async fn review_enqueue(
                &self,
                job: crate::review_pipeline::Job,
            ) -> anyhow::Result<String>;
            async fn review_reserve_analysis(
                &self,
                job: &crate::review_pipeline::Job,
                now: i64,
                account_limit: i64,
                global_limit: i64,
            ) -> anyhow::Result<bool>;
            async fn review_cue_job(
                &self,
                user: &str,
                cue: &crate::review_pipeline::Job,
            ) -> anyhow::Result<Option<crate::review_pipeline::Job>>;
            async fn review_job(
                &self,
                user: &str,
                id: &str,
            ) -> anyhow::Result<Option<crate::review_pipeline::Job>>;
            async fn review_claim(
                &self,
                now: i64,
                lease_ms: i64,
                interested_only: bool,
            ) -> anyhow::Result<Option<crate::review_pipeline::Job>>;
            async fn review_finish(
                &self,
                job: &crate::review_pipeline::Job,
                analysis: Option<crate::review_pipeline::Analysis>,
                error: Option<String>,
                now: i64,
            ) -> anyhow::Result<bool>;
            async fn review_worker_heartbeat(
                &self,
                now: i64,
            ) -> anyhow::Result<()>;
            async fn review_commit_content(
                &self,
                user: &str,
                commit: &crate::review_pipeline::content::ContentCommit,
            ) -> anyhow::Result<
                Option<crate::review_pipeline::content::Manifest>,
            >;
            async fn review_content(
                &self,
                user: &str,
                source: &str,
            ) -> anyhow::Result<
                Option<crate::review_pipeline::content::Manifest>,
            >;
            async fn review_worker_seen(&self) -> anyhow::Result<Option<i64>>;
            async fn review_knowledge(
                &self,
                user: &str,
                forms: &[String],
            ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>>;
            async fn review_import(
                &self,
                user: &str,
                records: Vec<crate::review_pipeline::Knowledge>,
            ) -> anyhow::Result<bool>;
            async fn review_publish(
                &self,
                user: &str,
                id: &str,
                now: i64,
            ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;

            async fn watch_context_get(
                &self,
                user: &str,
                key: &str,
            ) -> anyhow::Result<Option<String>>;
            async fn watch_context_put(
                &self,
                user: &str,
                key: &str,
                payload: &str,
            ) -> anyhow::Result<()>;
            /// Save only if the row still matches what the generator read. None
            /// expects an absent row. A concurrent change returns false.
            async fn watch_context_compare_and_set(
                &self,
                user: &str,
                key: &str,
                previous: Option<&str>,
                payload: &str,
            ) -> anyhow::Result<bool>;
            async fn watch_context_existing_keys(
                &self,
                user: &str,
                keys: &[String],
            ) -> anyhow::Result<HashSet<String>>;
            async fn watch_context_recent(
                &self,
                user: &str,
            ) -> anyhow::Result<Vec<String>>;
            async fn watch_review_browse(
                &self,
                user: &str,
                query: &crate::watch_shelf::BrowseQuery,
                now: i64,
            ) -> anyhow::Result<crate::watch_shelf::Page> {
                Ok(query.in_memory(self.watch_review_list(user).await?, now))
            }
            async fn watch_review_list(
                &self,
                user: &str,
            ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;
            async fn watch_review_scoped(
                &self,
                user: &str,
                scope: crate::watch_review::ReviewScope<'_>,
            ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;
            async fn watch_review_is_bookmark(
                &self,
                user: &str,
                id: &str,
            ) -> anyhow::Result<bool>;
            async fn watch_review_untimed_candidates(
                &self,
                user: &str,
                lang: &str,
                episode: &str,
            ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;
            async fn watch_review_save(
                &self,
                user: &str,
                item: crate::watch_review::WatchItem,
            ) -> anyhow::Result<crate::watch_review::WatchItem>;
            async fn watch_review_action(
                &self,
                user: &str,
                action: crate::watch_review::WatchAction,
                daily_limit: usize,
            ) -> anyhow::Result<Option<crate::watch_review::WatchItem>>;

            /// Rebuildable public-provider profile and per-account target
            /// snapshot caches. Show-scoped attention decisions, ordered by
            /// event time then UUID.
            async fn target_feedback(
                &self,
                user: &str,
                lang: &str,
                tmdb: i64,
            ) -> anyhow::Result<Vec<LearningAction>>;
            async fn target_season_profiles(
                &self,
                prefix: &str,
            ) -> anyhow::Result<Vec<(String, String)>>;
            async fn target_profile_get(
                &self,
                key: &str,
            ) -> anyhow::Result<Option<String>>;
            async fn target_profile_put(
                &self,
                key: &str,
                payload: &str,
            ) -> anyhow::Result<()>;
            async fn target_pick_get(
                &self,
                user: &str,
                key: &str,
            ) -> anyhow::Result<Option<String>>;
            async fn target_pick_put(
                &self,
                user: &str,
                key: &str,
                payload: &str,
            ) -> anyhow::Result<()>;
        }
    };
}

pub(super) use learning_methods;
