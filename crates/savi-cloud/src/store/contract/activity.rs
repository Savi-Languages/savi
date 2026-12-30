macro_rules! activity_methods {
    ($collect:ident $remaining:tt $($methods:tt)*) => {
        $collect! {
            $remaining
            $($methods)*

            /// Ingest a batch for a user. Idempotent on the client UUID;
            /// assigns a monotonic server `seq` to each newly stored row.
            async fn ingest(
                &self,
                user_id: &str,
                batch: EventBatch,
            ) -> anyhow::Result<PushResponse>;

            /// Raw encounter + action streams for one user + language.
            async fn streams(
                &self,
                user_id: &str,
                lang: &str,
            ) -> anyhow::Result<Streams>;

            /// Events for this user+language ABOVE `after_seq`, for the SV-26
            /// delta fold — plus the two numbers that let the caller decide
            /// whether a delta is safe at all. See [`StreamDelta`].
            async fn streams_since(
                &self,
                user_id: &str,
                lang: &str,
                after_seq: i64,
            ) -> anyhow::Result<StreamDelta>;

            /// "Has anything changed?" asked DIRECTLY: `(highest seq, total
            /// rows)` for this user+language, in ONE round trip transferring
            /// two numbers.
            ///
            /// `None` for the seq when the user has no events in this language
            /// at all — distinct from seq 0, which is a real row.
            ///
            /// Exists because that question dominated the warm read path. A
            /// cached fold still has to be checked against the log — with
            /// several Cloud Run instances, memory alone cannot know whether a
            /// sibling ingested something — and [`Self::streams_since`]
            /// answered it by fetching every new event plus a three-table
            /// `COUNT(*)`: five sequential round trips to discover that nothing
            /// had happened. Measured at ~1.9s on a 299ms-RTT link, all of it
            /// latency, none of it data.
            ///
            /// The common case is "nothing new", so ask that first and fetch
            /// only when the answer is yes.
            async fn event_watermark(
                &self,
                user_id: &str,
                lang: &str,
            ) -> anyhow::Result<(Option<i64>, i64)>;

            /// The DISTINCT lemmas this user graded at or after `since_ms`, in
            /// one language — half of "words reviewed today", where the caller
            /// says when today began.
            ///
            /// Distinct rather than a row count because relearning re-shows a
            /// lapsed word later in the same session; counting the rows would
            /// tell someone they reviewed 40 words when they cleared 25, which
            /// is the same inflation `Deck::review_day_words` is a SET to
            /// avoid.
            ///
            /// Answered from the event log rather than the folded deck because
            /// the deck keeps review days at UTC-day grain, and a local day is
            /// a calendar fact this server refuses to compute — for a UTC-3
            /// learner a UTC day rolls over at 21:00, so an evening session
            /// would report tomorrow's count. The client sends its own
            /// midnight, matching the contract `gainsFrom` and
            /// `/v2/stats/engagement` already follow.
            ///
            /// Returns the lemmas rather than a count (SV-10) so the caller can
            /// UNION them with the words practised in a scene before counting.
            /// A day's distinct reviews is a few hundred strings at most, and a
            /// count on each side separately would double-count every word that
            /// was both drilled and used.
            async fn reviewed_lemmas_since(
                &self,
                user_id: &str,
                lang: &str,
                since_ms: i64,
            ) -> anyhow::Result<Vec<String>>;

            /// The DISTINCT surfaces this user PRODUCED in a scene at or after
            /// `since_ms` — the other half of "words reviewed today" (SV-10).
            ///
            /// Surfaces, not lemmas: `token_encounters` is Level-1 and stores
            /// what was actually said. The caller lemmatizes with the same
            /// analyzer the fold uses, which is the only way the two halves can
            /// be compared at all.
            ///
            /// Production only (`chat:spoken:` and `chat:echo:`). Reading a
            /// word an NPC said is exposure, not retrieval, and counting it
            /// would make a scene where the learner said nothing report a day's
            /// work. Echoes count because the founder's rule is that production
            /// counts whenever the word is uttered — the echo split prices it
            /// lower, it does not erase it.
            async fn scene_practice_surfaces_since(
                &self,
                user_id: &str,
                lang: &str,
                since_ms: i64,
            ) -> anyhow::Result<Vec<String>>;

            /// The persisted Level-2 projection for `(user, lang)` (SV-26), or
            /// `None` when absent or stamped with a different
            /// `projection_version` — a code change to any fold input must
            /// re-fold rather than serve stale numbers.
            async fn lemma_state_load(
                &self,
                user_id: &str,
                lang: &str,
                projection_version: i32,
            ) -> anyhow::Result<Option<PersistedProjection>>;

            /// Replace the persisted projection for `(user, lang)`.
            ///
            /// A full replace, not a merge: the rows are a snapshot of one
            /// fold, and a partial write would leave a lemma's state from one
            /// fold beside the cursor from another — which reads as complete
            /// and is not. Cheap because this runs on a fold, not per request.
            async fn lemma_state_save(
                &self,
                user_id: &str,
                lang: &str,
                projection: &PersistedProjection,
                projection_version: i32,
            ) -> anyhow::Result<SnapshotSave>;

            /// Engagement sessions for the stats read, **pre-aggregated to
            /// `(bucket, kind, source)`** — one synthetic session per group,
            /// carrying the summed `engaged_ms` / `speaking_ms` /
            /// `spoken_token_count` and `started_at_ms` pinned to the bucket
            /// start.
            ///
            /// Measured, not guessed
            /// (`crates/savi-core/tests/engagement_scale.rs`): folding 200k
            /// sessions costs 21ms, so the projection was never the bottleneck
            /// — moving ~10MB of rows out of Postgres was. Grouping in the
            /// STORE cuts the transfer while leaving every Level-2 fold
            /// untouched.
            ///
            /// Returning sessions rather than a new row type is what keeps the
            /// projection identical: `bucket_over` attributes a session wholly
            /// to its `started_at_ms` bucket (it never splits one across
            /// buckets), and all four folds are sums keyed on subsets of this
            /// grain — so they cannot tell a group from the rows it replaces.
            ///
            /// `source` stays in the grain because the stats read re-projects
            /// `ambient` sessions by app name at READ time (the
            /// `deliberateApps` setting). Dropping it would bake in a `kind`
            /// that is meant to stay re-derivable, and silently break that
            /// setting on historical data.
            async fn sessions_rolled_up(
                &self,
                user_id: &str,
                lang: Option<&str>,
                from_ms: i64,
                to_ms: i64,
                bucket_ms: i64,
            ) -> anyhow::Result<Vec<EngagementSession>>;

            /// [`Self::sessions_rolled_up`] restricted to sessions whose
            /// `source` starts with `source_prefix` — the `import:netflix:`
            /// rows the stats read turns into `importedDays`.
            ///
            /// Those rows are read over a window padded a day either side of
            /// the measured one, so that a date-only import keeps its recorded
            /// calendar date when the viewer changes timezone. Reading that
            /// padded window with the plain rollup transferred the ENTIRE
            /// measured rollup a second time (a superset of it, in fact) on
            /// every stats read, to keep the handful of import groups — the
            /// same shape of waste SV-49 removed from the gap-bridging path
            /// with [`Self::deliberate_ambient_sessions`].
            ///
            /// This default impl IS the reference semantics, over
            /// [`Self::sessions_rolled_up`]. `PgStore` overrides it to filter
            /// in SQL — the entire point — and the in-memory store overrides it
            /// to keep its transfer counter honest.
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
                    .sessions_rolled_up(
                        user_id, lang, from_ms, to_ms, bucket_ms,
                    )
                    .await?;
                Ok(rolled
                    .into_iter()
                    .filter(|s| source_has_prefix(s, source_prefix))
                    .collect())
            }

            /// Engagement sessions started in `[from_ms, to_ms)`, optionally
            /// one language, ordered by `started_at_ms`.
            ///
            /// The window is a half-open range of **UTC instants** — no
            /// calendar arithmetic happens in the store or anywhere above it.
            /// The Level-2 fold into buckets is savi-core's job; cutting local
            /// days out of those is the client's.
            async fn sessions(
                &self,
                user_id: &str,
                lang: Option<&str>,
                from_ms: i64,
                to_ms: i64,
            ) -> anyhow::Result<Vec<EngagementSession>>;

            /// The `ambient:` sessions of the user's deliberate-practice apps
            /// only — the raw rows the stats read's gap-bridging needs (SV-49).
            ///
            /// The bridging path used to call [`Self::sessions`] and filter in
            /// the handler, which transferred EVERY session in the window to
            /// keep a handful: ~100 stats reads/day × ~1,050 rows was ~24
            /// MB/day of Supabase egress for a feature that only ever looks at
            /// the named apps' rows.
            ///
            /// The filter is a superset of what bridging keeps, by design: it
            /// matches on the `ambient:` source prefix and
            /// [`is_deliberate_bundle`], but NOT on `kind` — an unknown kind
            /// degrades to `Ambient` at read time (see `row_to_session`), and
            /// re-deriving that fallback in SQL would fork the rule.
            /// `bridge_deliberate_gaps` stays the arbiter; a few extra rows
            /// cost nothing, a missing row silently loses practice time.
            ///
            /// This default impl IS the reference semantics, over
            /// [`Self::sessions`]. `PgStore` overrides it to filter in SQL —
            /// the entire point — and the in-memory store overrides it to keep
            /// its transfer counter honest.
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
        }
    };
}

pub(super) use activity_methods;
