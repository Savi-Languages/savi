//! savi-cloud entry point. Stateless 12-factor: all config via env, so the
//! same binary runs locally and on Cloud Run.
//!
//! Env:
//! - `PORT`                 (default 8080)
//! - `SUPABASE_JWT_SECRET`  HS256 secret — REQUIRED (fail-closed auth)
//! - `SUPABASE_JWT_AUD`     audience (default "authenticated")
//! - `SAVI_ALLOW_DEV_AUTH`  set to `1` to permit DEV auth when no secret is
//!                          set — LOCAL DEV ONLY; it disables authentication
//! - `DATABASE_URL`         required when built `--features postgres`

use std::sync::Arc;

use savi_core::analyzer::AnalyzerRegistry;

use savi_cloud::auth::Auth;
use savi_cloud::store::Store;
use savi_cloud::{build_router, AppState};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8080);

    // Fail closed: refuse to start without a real verifier unless dev auth is
    // explicitly opted into. A forgotten secret must not silently disable auth.
    let auth = match std::env::var("SUPABASE_JWT_SECRET") {
        Ok(secret) if !secret.is_empty() => Auth::Supabase {
            secret,
            audience: std::env::var("SUPABASE_JWT_AUD").unwrap_or_else(|_| "authenticated".into()),
        },
        _ if std::env::var("SAVI_ALLOW_DEV_AUTH").as_deref() == Ok("1") => {
            eprintln!("WARNING: DEV auth enabled via SAVI_ALLOW_DEV_AUTH=1 — NO real authentication");
            Auth::Dev
        }
        _ => anyhow::bail!(
            "SUPABASE_JWT_SECRET is required; set SAVI_ALLOW_DEV_AUTH=1 for local dev only"
        ),
    };

    let store = build_store().await?;
    let state = Arc::new(AppState { store, analyzers: AnalyzerRegistry::new(), auth });

    let addr = format!("0.0.0.0:{port}");
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    eprintln!("savi-cloud listening on http://{addr}");
    axum::serve(listener, build_router(state)).await?;
    Ok(())
}

#[cfg(feature = "postgres")]
async fn build_store() -> anyhow::Result<Arc<dyn Store>> {
    let url = std::env::var("DATABASE_URL")
        .map_err(|_| anyhow::anyhow!("DATABASE_URL is required (built with --features postgres)"))?;
    let store = savi_cloud::store::PgStore::connect(&url).await?;
    store.migrate().await?;
    Ok(Arc::new(store))
}

#[cfg(not(feature = "postgres"))]
async fn build_store() -> anyhow::Result<Arc<dyn Store>> {
    eprintln!("WARNING: built without `postgres` — in-memory store, data is NOT persisted");
    Ok(Arc::new(savi_cloud::store::InMemoryStore::default()))
}
