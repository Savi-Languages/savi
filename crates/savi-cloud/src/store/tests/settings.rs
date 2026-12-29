use super::super::settings::{leaf_to_json, reassemble};
use super::*;

fn leaf(key: &str, value: &str, ty: &str, v: i64, ts: i64) -> Leaf {
    Leaf {
        key: key.into(),
        value: value.into(),
        value_type: ty.into(),
        version: v,
        updated_at_ms: ts,
    }
}

#[test]
fn flatten_and_reassemble_round_trip_an_object() {
    let v = serde_json::json!({ "enabled": true,
         "vaultPath": "Learning/Savi",
         "vaultFolderId": null });
    let leaves = flatten("audioSync", &v).unwrap();
    let keys: Vec<_> = leaves.iter().map(|(k, _, _)| k.as_str()).collect();
    assert!(keys.contains(&"audioSync.enabled"));
    assert!(keys.contains(&"audioSync.vaultPath"));
    assert!(keys.contains(&"audioSync.vaultFolderId"));
    let stored: Vec<Leaf> = leaves
        .iter()
        .map(|(k, val, t)| leaf(k, val, t, 1, 1))
        .collect();
    assert_eq!(
        reassemble("audioSync", &stored),
        v,
        "leaves reassemble to the original object"
    );
}

#[test]
fn scalar_setting_round_trips_without_wrapping() {
    let v = serde_json::json!("hello");
    let leaves = flatten("greeting", &v).unwrap();
    assert_eq!(leaves.len(), 1);
    assert_eq!(leaves[0].0, "greeting", "a scalar keys exactly the top key");
    assert_eq!(
        reassemble("greeting", &[leaf("greeting", "hello", "string", 1, 1)]),
        v
    );
}

#[test]
fn type_fidelity_is_preserved() {
    assert_eq!(leaf_to_json("true", "bool"), serde_json::json!(true));
    assert_eq!(leaf_to_json("false", "bool"), serde_json::json!(false));
    assert_eq!(leaf_to_json("42", "number"), serde_json::json!(42));
    assert_eq!(leaf_to_json("hi", "string"), serde_json::json!("hi"));
    assert_eq!(leaf_to_json("", "null"), serde_json::Value::Null);
}

#[test]
fn flatten_rejects_arrays() {
    assert!(flatten("k", &serde_json::json!([1, 2, 3])).is_err());
}

#[tokio::test]
async fn in_memory_settings_decompose_and_reassemble() {
    let store = InMemoryStore::default();
    let v = serde_json::json!({ "enabled": true,
         "vaultPath": "Learning/Savi",
         "vaultFolderId": null });
    let row = store
        .put_setting("u1", "audioSync", v.clone(), 100)
        .await
        .unwrap();
    assert_eq!(row.value, v);
    assert_eq!(row.version, 1);
    assert_eq!(row.updated_at_ms, 100);
    // GET reassembles the identical object.
    let all = store.settings("u1").await.unwrap();
    assert_eq!(all["audioSync"].value, v);

    // A later write that drops a field removes that leaf; version bumps.
    let v2 = serde_json::json!({ "enabled": false });
    let row2 = store
        .put_setting("u1", "audioSync", v2.clone(), 200)
        .await
        .unwrap();
    assert_eq!(row2.value, v2);
    assert_eq!(row2.version, 2);
    assert_eq!(store.settings("u1").await.unwrap()["audioSync"].value, v2);

    // A stale write is rejected atomically (returns the winner, no bump).
    let stale = store
        .put_setting(
            "u1",
            "audioSync",
            serde_json::json!({ "enabled": true }),
            150,
        )
        .await
        .unwrap();
    assert_eq!(stale.value, v2, "stale write must not apply");
    assert_eq!(stale.version, 2, "rejected write must not bump the version");
}
