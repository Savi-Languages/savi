#[cfg(feature = "postgres")]
use super::fixtures::{book, ID};
use super::*;

#[cfg(feature = "postgres")]
#[tokio::test]
async fn postgres_reading_preserves_ownership_and_single_winner_progress() {
    use savi_cloud::store::{PgStore, Store};
    let Ok(url) = std::env::var("READING_TEST_DATABASE_URL") else {
        return;
    };
    let a = PgStore::connect_for_tests(&url).await.unwrap();
    a.migrate().await.unwrap();
    let b = PgStore::connect_for_tests(&url).await.unwrap();
    let user = uuid::Uuid::new_v4().to_string();
    let record: savi_cloud::reading::Record = serde_json::from_value(json!({
        "document": book(), "progress": {}, "version": 1, "updatedAtMs": 1
    }))
    .unwrap();
    let (saved, created) =
        a.reading_create(&user, record.clone()).await.unwrap();
    assert!(created);
    assert_eq!(saved.document.title, "夜の本");
    assert!(!b.reading_create(&user, record).await.unwrap().1);
    assert!(a.reading_get("another-user", ID).await.unwrap().is_none());
    let first = savi_cloud::reading::Progress {
        audio_ms: 500,
        ..Default::default()
    };
    let second = savi_cloud::reading::Progress {
        audio_ms: 900,
        ..Default::default()
    };
    let (r1, r2) = tokio::join!(
        a.reading_update(&user, ID, 1, first),
        b.reading_update(&user, ID, 1, second)
    );
    let (r1, r2) = (r1.unwrap(), r2.unwrap());
    assert_eq!(usize::from(r1.is_some()) + usize::from(r2.is_some()), 1);
    let winner = r1.or(r2).unwrap();
    let reread = a.reading_get(&user, ID).await.unwrap().unwrap();
    assert_eq!(reread.version, 2);
    assert_eq!(reread.progress, winner.progress);
    assert_eq!(
        a.reading_list(&user).await.unwrap()[0].progress,
        winner.progress
    );
}
