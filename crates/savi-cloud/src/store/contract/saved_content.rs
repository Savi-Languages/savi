macro_rules! saved_content_methods {
    ($collect:ident $remaining:tt $($methods:tt)*) => {
        $collect! {
            $remaining
            $($methods)*

            /// Upsert one saved scene (SV-10). A scene is saved repeatedly as
            /// it is played, so this replaces rather than inserts — unless it
            /// is a tombstone, which this never overwrites
            /// ([`ChatWrite::Deleted`]).
            async fn chat_session_put(
                &self,
                user_id: &str,
                row: ChatSessionRow,
            ) -> anyhow::Result<ChatWrite<()>>;

            /// Record one appended turn on an EXISTING, live scene.
            ///
            /// On a tombstone this only raises `part_count` to cover the turn,
            /// and answers [`ChatWrite::Deleted`]: the caller removes the
            /// object it just wrote, and if that fails, a repeated DELETE still
            /// knows the part is there to remove.
            ///
            /// An update, never an upsert. Appending used to read the row,
            /// write the object, then upsert the whole row back — so a DELETE
            /// landing between the read and the upsert was undone by it, and
            /// the deleted scene came back. A turn for a scene that is gone now
            /// finds nothing to update.
            async fn chat_session_append(
                &self,
                user_id: &str,
                id: &str,
                turn: ChatTurnUpdate,
            ) -> anyhow::Result<ChatWrite<ChatSessionRow>>;

            /// This user's LIVE scenes, newest first. `lang` filters when
            /// given.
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

            /// Mark a scene deleted and wipe its text, answering the row as it
            /// now stands; `None` when there is no such row. Idempotent: on a
            /// tombstone it keeps the first `deleted_at_ms`, so a retried
            /// DELETE re-reads the final `part_count` and finishes the object
            /// cleanup.
            async fn chat_session_tombstone(
                &self,
                user_id: &str,
                id: &str,
                at_ms: i64,
            ) -> anyhow::Result<Option<ChatSessionRow>>;

            /// REPLACE-upsert one uploaded subtitle file under its episode
            /// identity (user + lang + tmdb + season + episode) — the simulate
            /// flow's upload cache.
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
            /// (user, lang, tmdb_id, media_type, season, watch_glossed) is
            /// deleted first — children cascade — then the new row + genres +
            /// gains land in one transaction. A film's season is `None`; two
            /// films collapse onto the same identity via
            /// `COALESCE(season_number, -1)` (SV-48), so a film and a series
            /// sharing a `tmdb_id` never collide.
            async fn simulation_put(
                &self,
                user_id: &str,
                row: ShowSimulationRow,
                genres: &[String],
                gains: &[SimGainRow],
            ) -> anyhow::Result<()>;

            /// One user + language's simulations, newest first, each with its
            /// genres (the watchlist filters on them client-side).
            async fn simulations(
                &self,
                user_id: &str,
                lang: &str,
            ) -> anyhow::Result<Vec<(ShowSimulationRow, Vec<String>)>>;

            /// Full detail: row + genres + gains (lemma-sorted). None = absent
            /// or another user's.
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
    };
}

pub(super) use saved_content_methods;
