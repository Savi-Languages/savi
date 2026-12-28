use savi_core::sync::{EventBatch, PushResponse};
use serde_json::{from_value, to_value, Value};

// TypeScript checks this same fixture against the public client interfaces.
#[test]
fn sync_contract_round_trips_without_adding_or_dropping_fields() {
    let data: Value = serde_json::from_str(include_str!("wire.json")).unwrap();
    let batch: EventBatch = from_value(data["batch"].clone()).unwrap();
    let reply: PushResponse = from_value(data["response"].clone()).unwrap();
    assert_eq!(to_value(batch).unwrap(), data["batch"]);
    assert_eq!(to_value(reply).unwrap(), data["response"]);
}
