//! Persistent, loopback-only backend for desktop feature testing. Requires
//! SAVI_TEST_DATABASE_URL and SUPABASE_JWKS_URL. DATABASE_URL is ignored.
//! Optional one-time seed: SAVI_SEED_SOURCE_URL_FILE + SAVI_SEED_USER. The
//! source connection is read-only; migrations and all writes target the local
//! database.
use anyhow::{bail, Context, Result};
use savi_cloud::{
    auth::{Auth, JwksVerifier},
    build_router,
    store::{PgStore, Store},
    AppState,
};
use savi_core::{analyzer::AnalyzerRegistry, sync::EventBatch};
use std::sync::Arc;

fn validate_destination(raw: &str) -> Result<()> {
    let url = url::Url::parse(raw).context("invalid local database URL")?;
    if !matches!(url.scheme(), "postgres" | "postgresql")
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || url.path() != "/savi_feature_test"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        bail!(
            "test database must be \
             postgres://127.0.0.1:<port>/savi_feature_test without URL options"
        );
    }
    Ok(())
}

fn read_only_source(raw: &str) -> Result<String> {
    let mut url = url::Url::parse(raw)?;
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| key != "options")
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    url.set_query(None);
    url.query_pairs_mut()
        .extend_pairs(pairs)
        .append_pair("options", "-c default_transaction_read_only=on");
    Ok(url.into())
}

#[tokio::main]
async fn main() -> Result<()> {
    let destination = std::env::var("SAVI_TEST_DATABASE_URL")
        .context("SAVI_TEST_DATABASE_URL required; no in-memory fallback")?;
    validate_destination(&destination)?;
    let jwks = std::env::var("SUPABASE_JWKS_URL")
        .context("real JWT verification required")?;
    let verifier = Arc::new(JwksVerifier::new(
        jwks,
        std::env::var("SUPABASE_JWT_AUD")
            .unwrap_or_else(|_| "authenticated".into()),
    ));
    verifier
        .refresh()
        .await
        .map_err(|_| anyhow::anyhow!("JWKS unavailable"))?;
    let store = Arc::new(PgStore::connect(&destination).await?);
    store.migrate().await?;
    if let Ok(path) = std::env::var("SAVI_SEED_SOURCE_URL_FILE") {
        let user = std::env::var("SAVI_SEED_USER")?;
        let source = PgStore::connect_for_tests(&read_only_source(
            std::fs::read_to_string(path)?.trim(),
        )?)
        .await?;
        for lang in ["ja", "es", "en", "fr", "de"] {
            let (encounters, actions, reviews) =
                source.streams(&user, lang).await?;
            let result = store
                .ingest(
                    &user,
                    EventBatch {
                        encounters,
                        actions,
                        reviews,
                        sessions: vec![],
                    },
                )
                .await?;
            eprintln!(
                "read-only seed: {} {lang} events stored locally",
                result.stored
            );
        }
        let existing = store.settings(&user).await?;
        for (key, row) in source.settings(&user).await? {
            if !existing.contains_key(&key) {
                store
                    .put_setting(&user, &key, row.value, row.updated_at_ms)
                    .await?;
            }
        }
        // Do not copy provider credentials: configure local test keys
        // explicitly.
    }
    let bg = verifier.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
            if bg.refresh().await.is_err() {
                eprintln!("JWKS refresh failed; retaining cached keys");
            }
        }
    });
    let state = Arc::new(AppState {
        store,
        auth: Auth::SupabaseJwks(verifier),
        deck_cache: Default::default(),
        reading_evidence_cache: Default::default(),
        coverage_cache: Default::default(),
        distribution_cache: Default::default(),
        target_locks: Default::default(),
        analyzers: AnalyzerRegistry::new(),
        drive: None,
        ai: savi_cloud::ai::AiState::from_env(),
        posters: savi_cloud::posters::PosterState::from_env(),
        media: savi_cloud::shows::MediaMetaState::from_env(),
        subs: Arc::new(savi_cloud::opensubs::UreqOpenSubtitles),
        objects: None,
        stt: None,
        seal_key: None,
    });
    let port: u16 = std::env::var("PORT")
        .unwrap_or_else(|_| "8080".into())
        .parse()?;
    let listener =
        tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
            .await?;
    eprintln!("persistent test backend listening on 127.0.0.1:{port}");
    axum::serve(listener, build_router(state)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn seed_source_forces_read_only_even_if_options_requested_writes() {
        let source = concat!(
            "postgres://user:secret@source.example/db?sslmode=require",
            "&options=-c%20default_transaction_read_only%3Doff"
        );
        let value = read_only_source(source).unwrap();
        let parsed = url::Url::parse(&value).unwrap();
        let options: Vec<_> = parsed
            .query_pairs()
            .filter(|(key, _)| key == "options")
            .collect();
        assert_eq!(options.len(), 1);
        assert_eq!(options[0].1, "-c default_transaction_read_only=on");
        assert!(parsed
            .query_pairs()
            .any(|(key, value)| key == "sslmode" && value == "require"));
    }
    #[test]
    fn destination_is_an_explicit_local_test_database() {
        assert!(validate_destination(
            "postgres://savi:secret@127.0.0.1:55431/savi_feature_test"
        )
        .is_ok());
        for value in [
            "postgres://savi:secret@production.example:5432/savi_feature_test",
            "postgres://savi:secret@127.0.0.1:55431/postgres",
            concat!(
                "postgres://savi:secret@127.0.0.1:55431/savi_feature_test",
                "?host=production.example"
            ),
            "https://127.0.0.1:55431/savi_feature_test",
            "postgres://savi:secret@localhost:55431/savi_feature_test",
        ] {
            assert!(
                validate_destination(value).is_err(),
                "unsafe destination accepted"
            );
        }
    }
}
