use super::fixtures::connect;
use super::*;

#[tokio::test]
async fn api_keys_round_trip_on_real_postgres() {
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let row = ApiKeyRow {
        id: "k1".into(),
        provider: "anthropic".into(),
        key_value: "c2VhbGVk".into(),
        label: Some("mine".into()),
        exhausted_until_ms: 0,
        created_at_ms: 5,
        model: None,
        sealed: true,
    };
    assert!(store
        .api_key_put(&user, row.clone(), KeyCaps::NONE)
        .await
        .unwrap());
    let rows = store.api_keys(&user, Some("anthropic")).await.unwrap();
    assert_eq!(rows, vec![row]);
    assert!(store
        .api_keys("someone-else", None)
        .await
        .unwrap()
        .is_empty());
    assert!(!store.api_key_delete("someone-else", "k1").await.unwrap());
    assert!(store.api_key_delete(&user, "k1").await.unwrap());
    assert!(store.api_keys(&user, None).await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_key_inserts_cannot_exceed_the_caps_on_real_postgres() {
    // The count and the insert were two statements, so sixteen simultaneous
    // POSTs all counted zero and all inserted. The caps must hold for both
    // the per-provider limit and the total.
    let Some(store) = connect().await else {
        eprintln!("DATABASE_URL unset — skipping Postgres integration test");
        return;
    };
    // Eight stores, eight connections: the test store holds ONE connection,
    // which would serialize every insert and prove nothing. Separate stores
    // are also the case that matters, several cloud instances at once, which
    // an in-process lock could never cover.
    let url = std::env::var("DATABASE_URL").unwrap();
    let mut instances = vec![std::sync::Arc::new(store)];
    for _ in 1..8 {
        instances.push(std::sync::Arc::new(
            PgStore::connect_for_tests(&url).await.unwrap(),
        ));
    }
    let store = instances[0].clone();
    let user = format!("itest-{}", uuid::Uuid::new_v4());
    let caps = KeyCaps {
        per_provider: 3,
        total: 5,
    };
    let row = |i: usize, provider: &str| ApiKeyRow {
        // Ids are the table's primary key on their own, so unique per run.
        id: format!("{user}-{provider}{i}"),
        provider: provider.into(),
        key_value: "c2VhbGVk".into(),
        label: None,
        exhausted_until_ms: 0,
        created_at_ms: i as i64,
        model: None,
        sealed: true,
    };
    let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(32));
    let mut tasks = Vec::new();
    for i in 0..16 {
        for (p, provider) in ["anthropic", "openai"].into_iter().enumerate() {
            let store = instances[(i * 2 + p) % instances.len()].clone();
            let (user, row) = (user.clone(), row(i, provider));
            let barrier = barrier.clone();
            tasks.push(tokio::spawn(async move {
                barrier.wait().await;
                store.api_key_put(&user, row, caps).await.unwrap()
            }));
        }
    }
    let mut accepted = 0;
    for t in tasks {
        accepted += usize::from(t.await.unwrap());
    }
    let held = store.api_keys(&user, None).await.unwrap();
    assert_eq!(accepted, held.len());
    assert_eq!(held.len(), 5, "the total cap");
    for provider in ["anthropic", "openai"] {
        let n = held.iter().filter(|r| r.provider == provider).count();
        assert!(n <= 3, "{provider}: {n} keys over the per-provider cap");
    }
    for r in held {
        store.api_key_delete(&user, &r.id).await.unwrap();
    }
}
