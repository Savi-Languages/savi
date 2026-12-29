use super::fixtures::{app, app_on_unconsented, req, scene, send};
use super::*;

#[tokio::test]
async fn nothing_is_stored_until_the_disclosure_is_accepted() {
    // Consent lived only in the UI: a client that skipped the screen, or a
    // build older than its wording, could store transcripts anyway.
    let objects = Arc::new(InMemoryObjectStore::new());
    let app = app_on_unconsented(
        Some(objects.clone()),
        Arc::new(InMemoryStore::default()),
    );
    let (status, body) = send(
        &app,
        req("POST", "/v2/chat/sessions", "leon", Some(scene("s1"))),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["code"], "consent_required");
    assert!(objects.keys().is_empty());
}

#[test]
fn the_client_records_the_consent_version_the_server_requires() {
    let ts = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/ui/src/lib/chat/chatConsent.ts");
    let Ok(src) = std::fs::read_to_string(&ts) else {
        eprintln!("skipping: {} not present", ts.display());
        return;
    };
    let want = format!(
        "export const CHAT_CONSENT_VERSION = {};",
        savi_cloud::chat::CHAT_CONSENT_VERSION
    );
    assert!(src.contains(&want), "chatConsent.ts must declare `{want}`");
}
