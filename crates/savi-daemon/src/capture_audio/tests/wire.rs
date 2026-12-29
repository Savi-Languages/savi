use super::*;

#[test]
fn wire_ops_deserialize_the_extension_shape() {
    let json = concat!(
        r#"["#,
        "\n",
        r#"            "#,
        r#"{"op":"segment-start","segment":{"segmentId":"s0","mediaTimeM"#,
        r#"s":1234,"rate":1.5}},"#,
        "\n",
        r#"            {"op":"segment-end"}"#,
        "\n",
        r#"        ]"#,
    );
    let ops: Vec<WireSegmentOp> = serde_json::from_str(json).unwrap();
    match &ops[0] {
        WireSegmentOp::Start { segment } => {
            assert_eq!(segment.segment_id, "s0");
            assert_eq!(segment.media_time_ms, 1234);
            assert_eq!(segment.rate, 1.5);
        }
        other => panic!("expected start, got {other:?}"),
    }
    assert!(matches!(ops[1], WireSegmentOp::End));
}
