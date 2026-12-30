macro_rules! integrations_methods {
    ($collect:ident $remaining:tt $($methods:tt)*) => {
        $collect! {
            $remaining
            $($methods)*

            /// All settings rows for one user, keyed by setting name.
            async fn settings(
                &self,
                user_id: &str,
            ) -> anyhow::Result<BTreeMap<String, SettingRow>>;

            /// Last-write-wins upsert: applied iff `updated_at_ms >=` the
            /// stored timestamp (ties accept — two builders' devices, not a
            /// consensus problem). Returns the WINNING row either way, so the
            /// caller always converges on the stored state.
            async fn put_setting(
                &self,
                user_id: &str,
                key: &str,
                value: serde_json::Value,
                updated_at_ms: i64,
            ) -> anyhow::Result<SettingRow>;

            /// The stored resume point for one episode, if any.
            async fn playback_position(
                &self,
                user_id: &str,
                episode_key: &str,
            ) -> anyhow::Result<Option<PlaybackPositionRow>>;

            /// Last-write-wins upsert of a resume point: applied iff
            /// `row.updated_at_ms >=` the stored one. Returns the WINNING row
            /// either way, so a client that lost the race converges without a
            /// re-fetch.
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

            /// Upsert the sealed refresh token as UNCONFIRMED (re-connect
            /// replaces and resets confirmation; `created_at_ms` is preserved
            /// on replace).
            async fn drive_token_put(
                &self,
                user_id: &str,
                refresh_token_enc: Vec<u8>,
                google_email: Option<String>,
                scope: &str,
                now_ms: i64,
            ) -> anyhow::Result<()>;

            /// Mark the user's pending link confirmed. Returns the row, or
            /// `None` when there is nothing to confirm. Idempotent.
            async fn drive_token_confirm(
                &self,
                user_id: &str,
            ) -> anyhow::Result<Option<DriveTokenRow>>;

            async fn drive_token_delete(
                &self,
                user_id: &str,
            ) -> anyhow::Result<()>;

            /// Record an in-flight OAuth dance; sweeps expired rows as a side
            /// effect.
            async fn oauth_state_put(
                &self,
                state: &str,
                user_id: &str,
                pkce_verifier: &str,
                now_ms: i64,
            ) -> anyhow::Result<()>;

            /// SINGLE-USE take: removes and returns the row (None = unknown or
            /// already used). Expiry (OAUTH_STATE_TTL_MS) is the caller's check
            /// so the row is consumed either way.
            async fn oauth_state_take(
                &self,
                state: &str,
            ) -> anyhow::Result<Option<OauthStateRow>>;

            /// A cached artwork lookup. GLOBAL, not per-user — a show's poster
            /// is a fact about the show.
            async fn poster_get(
                &self,
                show_key: &str,
            ) -> anyhow::Result<Option<PosterRow>>;

            /// Upsert a lookup (a match or a recorded miss).
            async fn poster_put(&self, row: PosterRow) -> anyhow::Result<()>;

            /// The user's stored API keys, optionally one provider, oldest
            /// first — the rotation order the subtitle fetch path uses.
            async fn api_keys(
                &self,
                user_id: &str,
                provider: Option<&str>,
            ) -> anyhow::Result<Vec<ApiKeyRow>>;

            /// Store one key unless the user already holds `caps` worth;
            /// `false` when refused.
            ///
            /// The count and the insert are ONE operation. As a count in the
            /// handler followed by an insert, sixteen simultaneous POSTs all
            /// counted zero and all inserted — and every stored key is another
            /// provider attempt.
            async fn api_key_put(
                &self,
                user_id: &str,
                row: ApiKeyRow,
                caps: KeyCaps,
            ) -> anyhow::Result<bool>;

            /// True when a row was deleted (false = unknown id, or another
            /// user's).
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
        }
    };
}

pub(super) use integrations_methods;
