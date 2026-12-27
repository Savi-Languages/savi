//! savi-cloud entry point. Stateless 12-factor: all config via env, so the
//! same binary runs locally and on Cloud Run.
//!
//! Env (auth: set ONE of JWKS / secret / dev — checked in that order):
//! - `PORT`                 (default 8080)
//! - `SUPABASE_JWKS_URL`    Supabase JWKS endpoint for asymmetric (ES256/RS256)
//!                          verification — PREFERRED; no secret on our side
//! - `SUPABASE_JWT_SECRET`  HS256 shared secret (legacy fallback)
//! - `SUPABASE_JWT_AUD`     audience (default "authenticated")
//! - `SAVI_ALLOW_DEV_AUTH`  set to `1` to permit DEV auth when neither of the
//!                          above is set — LOCAL DEV ONLY; disables auth
//! - `DATABASE_URL`         required when built `--features postgres`
//!
//! Google Drive token broker (audio sync) — all four or none; when unset the
//! /v2/drive routes answer 501 and the rest of the API is unaffected:
//! - `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`
//! - `GOOGLE_OAUTH_REDIRECT_URL`  e.g.
//!     https://savi.tianxiaocao.com/v2/drive/oauth/callback
//! - `DRIVE_TOKEN_KEY`            base64 of 32 random bytes (Secret Manager);
//!                                seals refresh tokens at rest
//!
//! AI proxy (SV-16) — the cloud is the SOLE holder of LLM/translation keys. Any
//! subset may be set; a provider is used only when its key is present. When
//! none is set the /v2/ai routes answer 501. All are Secret Manager values in
//! prod (never plain env vars):
//! - `OPENROUTER_API_KEY` / `GEMINI_API_KEY` / `GROQ_API_KEY` /
//!   `CEREBRAS_API_KEY` / `OPENAI_API_KEY` / `SAVI_ANTHROPIC_API_KEY`
//!   — the chat fallback chain, tried in that order.
//! - `SAVI_<PROVIDER>_MODEL`     per-provider model override (OpenRouter
//!                              takes a
//!                               comma/newline list via
//!                               `SAVI_OPENROUTER_MODEL`).
//! - `DEEPL_API_KEYS`            comma-separated DeepL keys
//!                              (quota-fallthrough);
//!                               `DEEPL_API_KEY` also accepted for a single
//!                               key.

use std::sync::Arc;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::{Auth, JwksVerifier};
use savi_cloud::store::Store;
use savi_cloud::{build_router, AppState};
use savi_cloud::{savi_notice, savi_warn};

// The scheduler runs the image as a finite task, never an HTTP revision.
// Check the dedicated role before reading credentials or opening a database.
fn drain_mode(
    args: &[std::ffi::OsString],
    role: Option<&str>,
    service: bool,
    postgres: bool,
) -> anyhow::Result<bool> {
    if args.is_empty() {
        return Ok(false);
    }
    anyhow::ensure!(
        args.len() == 1 && args[0] == "review-drain",
        "expected no arguments or review-drain"
    );
    anyhow::ensure!(
        role == Some("savi-review-worker") && !service && postgres,
        "review-drain requires a dedicated PostgreSQL job"
    );
    Ok(true)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let drain = drain_mode(
        &std::env::args_os().skip(1).collect::<Vec<_>>(),
        std::env::var("SAVI_DB_APPLICATION_NAME").ok().as_deref(),
        std::env::var_os("K_SERVICE").is_some(),
        cfg!(feature = "postgres"),
    )?;
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);

    // Fail closed: refuse to start without a real verifier unless dev auth is
    // explicitly opted into. Preference order: asymmetric JWKS (no secret on
    // our side) > HS256 shared secret. A forgotten config must not disable
    // auth.
    let audience = std::env::var("SUPABASE_JWT_AUD")
        .unwrap_or_else(|_| "authenticated".into());
    let jwks_url = std::env::var("SUPABASE_JWKS_URL")
        .ok()
        .filter(|s| !s.is_empty());
    let secret = std::env::var("SUPABASE_JWT_SECRET")
        .ok()
        .filter(|s| !s.is_empty());
    let auth = if let Some(url) = jwks_url {
        let verifier = Arc::new(JwksVerifier::new(url, audience));
        // Load the keys before serving; refuse to boot if the JWKS is
        // unreachable (fail-closed — never serve with no way to verify tokens).
        verifier.refresh().await.map_err(|e| {
            anyhow::anyhow!("failed to load Supabase JWKS: {e}")
        })?;
        // Follow signing-key rotation without a restart.
        let bg = verifier.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
                if let Err(e) = bg.refresh().await {
                    savi_warn!(
                        "JWKS refresh failed (keeping cached keys): {e}"
                    );
                }
            }
        });
        savi_notice!("auth: Supabase asymmetric JWT verified via JWKS");
        Auth::SupabaseJwks(verifier)
    } else if let Some(secret) = secret {
        savi_warn!(
            "auth: Supabase HS256 shared secret (legacy — prefer \
             SUPABASE_JWKS_URL)"
        );
        Auth::Supabase { secret, audience }
    } else if std::env::var("SAVI_ALLOW_DEV_AUTH").as_deref() == Ok("1") {
        savi_warn!(
            "DEV auth enabled via SAVI_ALLOW_DEV_AUTH=1 — NO real \
             authentication"
        );
        Auth::Dev
    } else {
        anyhow::bail!(
            "set SUPABASE_JWKS_URL (preferred) or SUPABASE_JWT_SECRET; or \
                 SAVI_ALLOW_DEV_AUTH=1 for local dev only"
        )
    };

    anyhow::ensure!(
        !drain || !matches!(auth, Auth::Dev),
        "review-drain requires production authentication settings"
    );
    let store = build_store(drain).await?;
    let drive = build_drive()?;
    // The AI proxy holds every LLM/DeepL key (SV-16). `None` when no provider
    // key is set → /v2/ai routes answer 501; the rest of the API is unaffected.
    let ai = savi_cloud::ai::AiState::from_env();
    let posters = savi_cloud::posters::PosterState::from_env();
    // Show selector (SV-30): metadata shares TMDB_READ_TOKEN with posters;
    // the OpenSubtitles transport is credential-free here — user keys come
    // from the api_keys table per request.
    let media = savi_cloud::shows::MediaMetaState::from_env();
    let subs: Arc<dyn savi_cloud::opensubs::SubtitleProvider> =
        Arc::new(savi_cloud::opensubs::UreqOpenSubtitles);
    // SV-10: sealing secret for the user's OWN LLM provider keys. Absent is a
    // supported deployment — storing one 501s and everybody uses savi's chain.
    let seal_key = savi_cloud::keys::seal_key_from_env();
    // A dedicated job can run entirely on the owners' sealed credentials.
    let ai = ai.or_else(|| {
        (drain && seal_key.is_some()).then(|| {
            savi_cloud::ai::AiState::from_parts(
                vec![],
                vec![],
                Arc::new(savi_cloud::ai::UreqLlm),
            )
        })
    });
    // SV-10: push-to-talk speech for scene practice. Absent is supported —
    // the route 501s and the UI falls back to typing.
    let stt = savi_cloud::stt::SttState::from_env();
    // SV-10 scene transcripts. Absent is supported: scenes are playable, just
    // not saved, and /v2/chat/sessions answers 501.
    let objects =
        savi_cloud::objects::SupabaseObjectStore::from_env().map(|s| {
            std::sync::Arc::new(s)
                as std::sync::Arc<dyn savi_cloud::objects::ObjectStore>
        });
    let state = Arc::new(AppState {
        store,
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        auth,
        drive,
        ai,
        posters,
        media,
        subs,
        objects,
        stt,
        seal_key,
    });

    if drain {
        let count = savi_cloud::review_pipeline::drain(state).await?;
        savi_notice!("review batch finished: {count} claims");
        return Ok(());
    }

    let warm_state = state.clone();
    let warm_started = std::time::Instant::now();
    tokio::task::spawn_blocking(move || {
        savi_cloud::frequency::warm_all(&warm_state.analyzers)
    })
    .await
    .map_err(|e| anyhow::anyhow!("frequency warm-up panicked: {e}"))??;
    savi_notice!(
        "frequency bands warmed in {}ms",
        warm_started.elapsed().as_millis()
    );

    let addr = format!("0.0.0.0:{port}");
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    savi_notice!("savi-cloud listening on http://{addr}");
    axum::serve(listener, build_router(state)).await?;
    Ok(())
}

/// Assemble the Drive token broker from env, or `None` (→ 501s) when unset.
/// Half-set config is a hard boot error — a typo must not silently disable
/// the feature.
fn build_drive() -> anyhow::Result<Option<Arc<savi_cloud::drive::DriveState>>> {
    let vars = [
        "GOOGLE_OAUTH_CLIENT_ID",
        "GOOGLE_OAUTH_CLIENT_SECRET",
        "GOOGLE_OAUTH_REDIRECT_URL",
        "DRIVE_TOKEN_KEY",
    ];
    let values: Vec<Option<String>> = vars
        .iter()
        .map(|v| std::env::var(v).ok().filter(|s| !s.is_empty()))
        .collect();
    let set = values.iter().filter(|v| v.is_some()).count();
    if set == 0 {
        savi_notice!(
            "drive: not configured (GOOGLE_OAUTH_* unset) — /v2/drive \
             routes answer 501"
        );
        return Ok(None);
    }
    if set < vars.len() {
        let missing: Vec<&str> = vars
            .iter()
            .zip(&values)
            .filter(|(_, v)| v.is_none())
            .map(|(n, _)| *n)
            .collect();
        anyhow::bail!("drive: partial config — missing {}", missing.join(", "));
    }
    let mut values = values.into_iter().map(Option::unwrap);
    let (client_id, client_secret, redirect_url, key_b64) = (
        values.next().unwrap(),
        values.next().unwrap(),
        values.next().unwrap(),
        values.next().unwrap(),
    );
    let key = savi_cloud::crypto::TokenKey::from_base64(&key_b64)?;
    savi_notice!("drive: token broker configured (redirect: {redirect_url})");
    Ok(Some(Arc::new(savi_cloud::drive::DriveState::new(
        savi_cloud::google::OAuthClient {
            client_id,
            client_secret,
            redirect_url,
        },
        key,
        Arc::new(savi_cloud::google::UreqGoogle),
    ))))
}

#[cfg(feature = "postgres")]
async fn build_store(drain: bool) -> anyhow::Result<Arc<dyn Store>> {
    let url = std::env::var("DATABASE_URL").map_err(|_| {
        anyhow::anyhow!(
            "DATABASE_URL is required (built with --features postgres)"
        )
    })?;
    // Supabase's TRANSACTION pooler (port 6543) multiplexes backends and
    // collides with sqlx's prepared statements ("sqlx_s_N already exists" 500s
    // on every query). The session pooler (5432) is the supported path — refuse
    // to boot on the known-broken config instead of failing at request time.
    if url.contains(":6543") {
        anyhow::bail!(
            "DATABASE_URL points at the Supabase TRANSACTION pooler (:6543), \
             which breaks \
             sqlx prepared statements — use the SESSION pooler (same host, \
              port 5432)"
        );
    }
    let store = savi_cloud::store::PgStore::connect(&url).await?;
    // The web release owns migrations and shelf backfill. A scheduled
    // batch must not migrate the schema or start detached work on exit.
    if !drain {
        store.migrate().await?;
        store.start_review_shelf_backfill();
    }
    Ok(Arc::new(store))
}

#[cfg(not(feature = "postgres"))]
async fn build_store(_drain: bool) -> anyhow::Result<Arc<dyn Store>> {
    savi_warn!(
        "built without `postgres` — in-memory store, data is NOT persisted"
    );
    Ok(Arc::new(savi_cloud::store::InMemoryStore::default()))
}

#[cfg(test)]
mod tests {
    use super::drain_mode;

    #[test]
    fn only_a_dedicated_durable_job_may_drain() {
        let arg = ["review-drain".into()];
        let role = Some("savi-review-worker");
        assert!(!drain_mode(&[], role, true, true).unwrap());
        assert!(drain_mode(&arg, role, false, true).unwrap());
        for other in [None, Some("savi-production"), Some("savi-preview-9")] {
            assert!(drain_mode(&arg, other, false, true).is_err());
        }
        assert!(drain_mode(&arg, role, true, true).is_err());
        assert!(drain_mode(&arg, role, false, false).is_err());
        assert!(drain_mode(&["unknown".into()], role, false, true).is_err());
    }
}
