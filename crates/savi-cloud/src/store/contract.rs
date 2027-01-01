use super::*;
use async_trait::async_trait;

#[async_trait]
pub trait Store: Send + Sync {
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
    /// A fixed-size calibration sample; never load the full vocabulary per cue.
    async fn review_profile(
        &self,
        user: &str,
    ) -> anyhow::Result<serde_json::Value>;
    async fn review_all_knowledge(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::review_pipeline::Knowledge>>;
    async fn review_ingest_reading(&self, now: i64) -> anyhow::Result<bool>;
    /// Cheap revision for conditional Review reads, independent of worker
    /// progress.
    async fn review_view_revision(&self, user: &str) -> anyhow::Result<String>;
    async fn review_progress(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<serde_json::Value>>;
    async fn review_imported(&self, user: &str) -> anyhow::Result<bool>;
    async fn review_retry_failed(&self, user: &str) -> anyhow::Result<u64>;
    async fn review_retry(&self, user: &str, id: &str) -> anyhow::Result<bool>;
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
    async fn review_worker_heartbeat(&self, now: i64) -> anyhow::Result<()>;
    async fn review_commit_content(
        &self,
        user: &str,
        commit: &crate::review_pipeline::content::ContentCommit,
    ) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>>;
    async fn review_content(
        &self,
        user: &str,
        source: &str,
    ) -> anyhow::Result<Option<crate::review_pipeline::content::Manifest>>;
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
    /// Save only if the row still matches what the generator read.
    /// None expects an absent row. A concurrent change returns false.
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
    async fn known_review_items(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>>;
    async fn saved_review_items(
        &self,
        user: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::WatchItem>> {
        let mut items = self.watch_review_list(user).await?;
        items.retain(crate::watch_review::is_saved);
        Ok(items)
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
    ) -> anyhow::Result<Option<crate::watch_review::WatchItem>> {
        self.watch_review_action_with_history(user, action, daily_limit, None)
            .await
    }
    async fn watch_review_action_with_history(
        &self,
        user: &str,
        action: crate::watch_review::WatchAction,
        daily_limit: usize,
        history: Option<crate::watch_review::HistoryPrompt>,
    ) -> anyhow::Result<Option<crate::watch_review::WatchItem>>;

    /// Rebuildable public-provider profile and per-account target snapshot
    /// caches. Show-scoped attention decisions, ordered by event time then
    /// UUID.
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

    /// Ingest a batch for a user. Idempotent on the client UUID; assigns a
    /// monotonic server `seq` to each newly stored row.
    async fn ingest(
        &self,
        user_id: &str,
        batch: EventBatch,
    ) -> anyhow::Result<PushResponse>;

    /// Index distinct forms in batches. Clear only the timeline, never scores.
    async fn pending_history_forms(
        &self,
        user: &str,
        lang: &str,
    ) -> anyhow::Result<Vec<String>>;
    async fn index_history_forms(
        &self,
        user: &str,
        lang: &str,
        forms: Vec<(String, Option<String>)>,
    ) -> anyhow::Result<()>;
    async fn history_cutoff(
        &self,
        user: &str,
        lang: &str,
        term: &str,
        clear: Option<i64>,
    ) -> anyhow::Result<Option<i64>>;
    /// Select exact and verified inflected forms before limiting the result.
    async fn word_history(
        &self,
        user: &str,
        lang: &str,
        term: &str,
    ) -> anyhow::Result<(Vec<TokenEncounter>, Vec<ReviewEvent>)>;
    async fn history_checks(
        &self,
        user: &str,
        lang: &str,
        term: &str,
    ) -> anyhow::Result<Vec<crate::watch_review::LineCheck>>;

    /// Raw encounter + action streams for one user + language.
    async fn streams(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<Streams>;

    /// Events for this user+language ABOVE `after_seq`, for the SV-26 delta
    /// fold — plus the two numbers that let the caller decide whether a delta
    /// is safe at all. See [`StreamDelta`].
    async fn streams_since(
        &self,
        user_id: &str,
        lang: &str,
        after_seq: i64,
    ) -> anyhow::Result<StreamDelta>;

    /// "Has anything changed?" asked DIRECTLY: `(highest seq, total rows)` for
    /// this user+language, in ONE round trip transferring two numbers.
    ///
    /// `None` for the seq when the user has no events in this language at all —
    /// distinct from seq 0, which is a real row.
    ///
    /// Exists because that question dominated the warm read path. A cached fold
    /// still has to be checked against the log — with several Cloud Run
    /// instances, memory alone cannot know whether a sibling ingested something
    /// — and [`Self::streams_since`] answered it by fetching every new event
    /// plus a three-table `COUNT(*)`: five sequential round trips to discover
    /// that nothing had happened. Measured at ~1.9s on a 299ms-RTT link, all of
    /// it latency, none of it data.
    ///
    /// The common case is "nothing new", so ask that first and fetch only when
    /// the answer is yes.
    async fn event_watermark(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<(Option<i64>, i64)>;

    /// The DISTINCT lemmas this user graded at or after `since_ms`, in one
    /// language — half of "words reviewed today", where the caller says when
    /// today began.
    ///
    /// Distinct rather than a row count because relearning re-shows a lapsed
    /// word later in the same session; counting the rows would tell someone
    /// they reviewed 40 words when they cleared 25, which is the same
    /// inflation `Deck::review_day_words` is a SET to avoid.
    ///
    /// Answered from the event log rather than the folded deck because the
    /// deck keeps review days at UTC-day grain, and a local day is a calendar
    /// fact this server refuses to compute — for a UTC-3 learner a UTC day
    /// rolls over at 21:00, so an evening session would report tomorrow's
    /// count. The client sends its own midnight, matching the contract
    /// `gainsFrom` and `/v2/stats/engagement` already follow.
    ///
    /// Returns the lemmas rather than a count (SV-10) so the caller can UNION
    /// them with the words practised in a scene before counting. A day's
    /// distinct reviews is a few hundred strings at most, and a count on each
    /// side separately would double-count every word that was both drilled
    /// and used.
    async fn reviewed_lemmas_since(
        &self,
        user_id: &str,
        lang: &str,
        since_ms: i64,
    ) -> anyhow::Result<Vec<String>>;

    /// The DISTINCT surfaces this user PRODUCED in a scene at or after
    /// `since_ms` — the other half of "words reviewed today" (SV-10).
    ///
    /// Surfaces, not lemmas: `token_encounters` is Level-1 and stores what was
    /// actually said. The caller lemmatizes with the same analyzer the fold
    /// uses, which is the only way the two halves can be compared at all.
    ///
    /// Production only (`chat:spoken:` and `chat:echo:`). Reading a word an
    /// NPC said is exposure, not retrieval, and counting it would make a
    /// scene where the learner said nothing report a day's work. Echoes count
    /// because the founder's rule is that production counts whenever the word
    /// is uttered — the echo split prices it lower, it does not erase it.
    async fn scene_practice_surfaces_since(
        &self,
        user_id: &str,
        lang: &str,
        since_ms: i64,
    ) -> anyhow::Result<Vec<String>>;

    /// The persisted Level-2 projection for `(user, lang)` (SV-26), or `None`
    /// when absent or stamped with a different `projection_version` — a code
    /// change to any fold input must re-fold rather than serve stale numbers.
    async fn lemma_state_load(
        &self,
        user_id: &str,
        lang: &str,
        projection_version: i32,
    ) -> anyhow::Result<Option<PersistedProjection>>;

    /// Replace the persisted projection for `(user, lang)`.
    ///
    /// A full replace, not a merge: the rows are a snapshot of one fold, and a
    /// partial write would leave a lemma's state from one fold beside the
    /// cursor from another — which reads as complete and is not. Cheap because
    /// this runs on a fold, not per request.
    async fn lemma_state_save(
        &self,
        user_id: &str,
        lang: &str,
        projection: &PersistedProjection,
        projection_version: i32,
    ) -> anyhow::Result<SnapshotSave>;

    /// Japanese Reader exposures by UTC quarter-hour. No word text or IDs.
    async fn reader_counts(
        &self,
        user_id: &str,
        from_ms: i64,
        to_ms: i64,
    ) -> anyhow::Result<Vec<(i64, i64)>>;

    /// Engagement sessions for the stats read, **pre-aggregated to
    /// `(bucket, kind, source)`** — one synthetic session per group, carrying
    /// the summed `engaged_ms` / `speaking_ms` / `spoken_token_count` and
    /// `started_at_ms` pinned to the bucket start.
    ///
    /// Measured, not guessed (`crates/savi-core/tests/engagement_scale.rs`):
    /// folding 200k sessions costs 21ms, so the projection was never the
    /// bottleneck — moving ~10MB of rows out of Postgres was. Grouping in the
    /// STORE cuts the transfer while leaving every Level-2 fold untouched.
    ///
    /// Returning sessions rather than a new row type is what keeps the
    /// projection identical: `bucket_over` attributes a session wholly to its
    /// `started_at_ms` bucket (it never splits one across buckets), and all
    /// four folds are sums keyed on subsets of this grain — so they cannot
    /// tell a group from the rows it replaces.
    ///
    /// `source` stays in the grain because the stats read re-projects
    /// `ambient` sessions by app name at READ time (the `deliberateApps`
    /// setting). Dropping it would bake in a `kind` that is meant to stay
    /// re-derivable, and silently break that setting on historical data.
    async fn sessions_rolled_up(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bucket_ms: i64,
    ) -> anyhow::Result<Vec<EngagementSession>>;

    /// [`Self::sessions_rolled_up`] restricted to sessions whose `source`
    /// starts with `source_prefix` — the `import:netflix:` rows the stats
    /// read turns into `importedDays`.
    ///
    /// Those rows are read over a window padded a day either side of the
    /// measured one, so that a date-only import keeps its recorded calendar
    /// date when the viewer changes timezone. Reading that padded window with
    /// the plain rollup transferred the ENTIRE measured rollup a second time
    /// (a superset of it, in fact) on every stats read, to keep the handful of
    /// import groups — the same shape of waste SV-49 removed from the
    /// gap-bridging path with [`Self::deliberate_ambient_sessions`].
    ///
    /// This default impl IS the reference semantics, over
    /// [`Self::sessions_rolled_up`]. `PgStore` overrides it to filter in SQL —
    /// the entire point — and the in-memory store overrides it to keep its
    /// transfer counter honest.
    async fn sessions_rolled_up_by_source_prefix(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bucket_ms: i64,
        source_prefix: &str,
    ) -> anyhow::Result<Vec<EngagementSession>> {
        let rolled = self
            .sessions_rolled_up(user_id, lang, from_ms, to_ms, bucket_ms)
            .await?;
        Ok(rolled
            .into_iter()
            .filter(|s| source_has_prefix(s, source_prefix))
            .collect())
    }

    /// Engagement sessions started in `[from_ms, to_ms)`, optionally one
    /// language, ordered by `started_at_ms`.
    ///
    /// The window is a half-open range of **UTC instants** — no calendar
    /// arithmetic happens in the store or anywhere above it. The Level-2 fold
    /// into buckets is savi-core's job; cutting local days out of those is the
    /// client's.
    async fn sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
    ) -> anyhow::Result<Vec<EngagementSession>>;

    /// The `ambient:` sessions of the user's deliberate-practice apps only —
    /// the raw rows the stats read's gap-bridging needs (SV-49).
    ///
    /// The bridging path used to call [`Self::sessions`] and filter in the
    /// handler, which transferred EVERY session in the window to keep a
    /// handful: ~100 stats reads/day × ~1,050 rows was ~24 MB/day of Supabase
    /// egress for a feature that only ever looks at the named apps' rows.
    ///
    /// The filter is a superset of what bridging keeps, by design: it matches
    /// on the `ambient:` source prefix and [`is_deliberate_bundle`], but NOT
    /// on `kind` — an unknown kind degrades to `Ambient` at read time (see
    /// `row_to_session`), and re-deriving that fallback in SQL would fork the
    /// rule. `bridge_deliberate_gaps` stays the arbiter; a few extra rows cost
    /// nothing, a missing row silently loses practice time.
    ///
    /// This default impl IS the reference semantics, over [`Self::sessions`].
    /// `PgStore` overrides it to filter in SQL — the entire point — and the
    /// in-memory store overrides it to keep its transfer counter honest.
    async fn deliberate_ambient_sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
        from_ms: i64,
        to_ms: i64,
        bundles: &[String],
    ) -> anyhow::Result<Vec<EngagementSession>> {
        let raw = self.sessions(user_id, lang, from_ms, to_ms).await?;
        Ok(raw
            .into_iter()
            .filter(|s| session_is_deliberate_ambient(s, bundles))
            .collect())
    }

    /// All settings rows for one user, keyed by setting name.
    async fn settings(
        &self,
        user_id: &str,
    ) -> anyhow::Result<BTreeMap<String, SettingRow>>;

    /// Last-write-wins upsert: applied iff `updated_at_ms >=` the stored
    /// timestamp (ties accept — two builders' devices, not a consensus
    /// problem). Returns the WINNING row either way, so the caller always
    /// converges on the stored state.
    async fn put_setting(
        &self,
        user_id: &str,
        key: &str,
        value: serde_json::Value,
        updated_at_ms: i64,
    ) -> anyhow::Result<SettingRow> {
        self.write_setting(user_id, key, value, updated_at_ms, None)
            .await?
            .ok_or_else(|| anyhow::anyhow!("missing winning setting"))
    }

    /// When a version is supplied, check it and the timestamp under the
    /// same lock as the write. Zero means create only. None on conflict.
    async fn write_setting(
        &self,
        user_id: &str,
        key: &str,
        value: serde_json::Value,
        updated_at_ms: i64,
        expected_version: Option<i64>,
    ) -> anyhow::Result<Option<SettingRow>>;

    /// INSERT once per sample. Reads after conflicts return the same winner.
    async fn recall(
        &self,
        user: &str,
        key: &str,
        slot: i16,
        record: Option<&str>,
    ) -> anyhow::Result<Vec<String>>;

    /// The stored resume point for one episode, if any.
    async fn playback_position(
        &self,
        user_id: &str,
        episode_key: &str,
    ) -> anyhow::Result<Option<PlaybackPositionRow>>;

    /// Last-write-wins upsert of a resume point: applied iff
    /// `row.updated_at_ms >=` the stored one. Returns the WINNING row either
    /// way, so a client that lost the race converges without a re-fetch.
    async fn put_playback_position(
        &self,
        user_id: &str,
        episode_key: &str,
        row: PlaybackPositionRow,
    ) -> anyhow::Result<PlaybackPositionRow>;

    /// The user's sealed Drive refresh token, if connected.
    async fn drive_token_get(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Option<DriveTokenRow>>;

    /// Upsert the sealed refresh token as UNCONFIRMED (re-connect replaces and
    /// resets confirmation; `created_at_ms` is preserved on replace).
    async fn drive_token_put(
        &self,
        user_id: &str,
        refresh_token_enc: Vec<u8>,
        google_email: Option<String>,
        scope: &str,
        now_ms: i64,
    ) -> anyhow::Result<()>;

    /// Mark the user's pending link confirmed. Returns the row, or `None`
    /// when there is nothing to confirm. Idempotent.
    async fn drive_token_confirm(
        &self,
        user_id: &str,
    ) -> anyhow::Result<Option<DriveTokenRow>>;

    async fn drive_token_delete(&self, user_id: &str) -> anyhow::Result<()>;

    /// Record an in-flight OAuth dance; sweeps expired rows as a side effect.
    async fn oauth_state_put(
        &self,
        state: &str,
        user_id: &str,
        pkce_verifier: &str,
        now_ms: i64,
    ) -> anyhow::Result<()>;

    /// SINGLE-USE take: removes and returns the row (None = unknown or
    /// already used). Expiry (OAUTH_STATE_TTL_MS) is the caller's check so the
    /// row is consumed either way.
    async fn oauth_state_take(
        &self,
        state: &str,
    ) -> anyhow::Result<Option<OauthStateRow>>;

    /// A cached artwork lookup. GLOBAL, not per-user — a show's poster is a
    /// fact about the show.
    async fn poster_get(
        &self,
        show_key: &str,
    ) -> anyhow::Result<Option<PosterRow>>;

    /// Upsert a lookup (a match or a recorded miss).
    async fn poster_put(&self, row: PosterRow) -> anyhow::Result<()>;

    /// The user's stored API keys, optionally one provider, oldest first —
    /// the rotation order the subtitle fetch path uses.
    async fn api_keys(
        &self,
        user_id: &str,
        provider: Option<&str>,
    ) -> anyhow::Result<Vec<ApiKeyRow>>;

    /// Store one key unless the user already holds `caps` worth; `false`
    /// when refused.
    ///
    /// The count and the insert are ONE operation. As a count in the handler
    /// followed by an insert, sixteen simultaneous POSTs all counted zero and
    /// all inserted — and every stored key is another provider attempt.
    async fn api_key_put(
        &self,
        user_id: &str,
        row: ApiKeyRow,
        caps: KeyCaps,
    ) -> anyhow::Result<bool>;

    /// True when a row was deleted (false = unknown id, or another user's).
    async fn api_key_delete(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<bool>;

    /// Quota bookkeeping: skip this key until `until_ms`. A no-op for a
    /// foreign or unknown id.
    async fn api_key_mark_exhausted(
        &self,
        user_id: &str,
        id: &str,
        until_ms: i64,
    ) -> anyhow::Result<()>;

    /// Upsert one saved scene (SV-10). A scene is saved repeatedly as it is
    /// played, so this replaces rather than inserts — unless it is a
    /// tombstone, which this never overwrites ([`ChatWrite::Deleted`]).
    async fn chat_session_put(
        &self,
        user_id: &str,
        row: ChatSessionRow,
    ) -> anyhow::Result<ChatWrite<()>>;

    /// Record one appended turn on an EXISTING, live scene.
    ///
    /// On a tombstone this only raises `part_count` to cover the turn, and
    /// answers [`ChatWrite::Deleted`]: the caller removes the object it just
    /// wrote, and if that fails, a repeated DELETE still knows the part is
    /// there to remove.
    ///
    /// An update, never an upsert. Appending used to read the row, write the
    /// object, then upsert the whole row back — so a DELETE landing between
    /// the read and the upsert was undone by it, and the deleted scene came
    /// back. A turn for a scene that is gone now finds nothing to update.
    async fn chat_session_append(
        &self,
        user_id: &str,
        id: &str,
        turn: ChatTurnUpdate,
    ) -> anyhow::Result<ChatWrite<ChatSessionRow>>;

    /// This user's LIVE scenes, newest first. `lang` filters when given.
    async fn chat_sessions(
        &self,
        user_id: &str,
        lang: Option<&str>,
    ) -> anyhow::Result<Vec<ChatSessionRow>>;

    /// One scene, tombstones INCLUDED — the handlers decide what a
    /// tombstone means for their route.
    async fn chat_session(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<Option<ChatSessionRow>>;

    /// Mark a scene deleted and wipe its text, answering the row as it now
    /// stands; `None` when there is no such row. Idempotent: on a tombstone
    /// it keeps the first `deleted_at_ms`, so a retried DELETE re-reads the
    /// final `part_count` and finishes the object cleanup.
    async fn chat_session_tombstone(
        &self,
        user_id: &str,
        id: &str,
        at_ms: i64,
    ) -> anyhow::Result<Option<ChatSessionRow>>;

    /// REPLACE-upsert one uploaded subtitle file under its episode identity
    /// (user + lang + tmdb + season + episode) — the simulate flow's upload
    /// cache.
    async fn subtitle_upload_put(
        &self,
        user_id: &str,
        row: SubtitleUploadRow,
    ) -> anyhow::Result<()>;

    /// The cached upload for one episode, if any.
    async fn subtitle_upload_get(
        &self,
        user_id: &str,
        lang: &str,
        tmdb_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> anyhow::Result<Option<SubtitleUploadRow>>;

    /// REPLACE-upsert one simulation: any existing row for the same
    /// (user, lang, tmdb_id, media_type, season, watch_glossed) is deleted
    /// first — children cascade — then the new row + genres + gains land in
    /// one transaction. A film's season is `None`; two films collapse onto
    /// the same identity via `COALESCE(season_number, -1)` (SV-48), so a
    /// film and a series sharing a `tmdb_id` never collide.
    async fn simulation_put(
        &self,
        user_id: &str,
        row: ShowSimulationRow,
        genres: &[String],
        gains: &[SimGainRow],
    ) -> anyhow::Result<()>;

    /// One user + language's simulations, newest first, each with its genres
    /// (the watchlist filters on them client-side).
    async fn simulations(
        &self,
        user_id: &str,
        lang: &str,
    ) -> anyhow::Result<Vec<(ShowSimulationRow, Vec<String>)>>;

    /// Full detail: row + genres + gains (lemma-sorted). None = absent or
    /// another user's.
    async fn simulation_get(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<SavedSimulation>;

    /// True when a row was deleted (children cascade with it).
    async fn simulation_delete(
        &self,
        user_id: &str,
        id: &str,
    ) -> anyhow::Result<bool>;
}
