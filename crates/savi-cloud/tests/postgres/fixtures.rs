use super::*;

/// ONE connection per test, not the production pool of five.
///
/// `#[tokio::test]` gives every test its own runtime, so a shared pool is not
/// available (its background tasks would die with the first runtime to finish)
/// — each test connects for itself. At five apiece, eight tests in parallel ask
/// for forty clients against the pooler's cap of fifteen, and the ones that
/// lose fail with errors about whatever they were doing rather than about
/// connections. That happened the moment this file reached eight tests, and it
/// reads exactly like three unrelated regressions.
pub(super) async fn connect() -> Option<PgStore> {
    let url = std::env::var("DATABASE_URL")
        .ok()
        .filter(|u| !u.is_empty())?;
    let store = PgStore::connect_for_tests(&url)
        .await
        .expect("connect to DATABASE_URL");
    store.migrate().await.expect("apply migrations");
    Some(store)
}
