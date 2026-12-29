use super::*;
#[test]
fn research_preserves_bounded_provider_excerpts_not_generated_prose() {
    let body = serde_json::json!({"choices":[{"finish_reason":"stop",
        "message":{
        "content":"Unverified model claim", "annotations":[
            {"type":"url_citation",
                "url_citation":{"url":"https://source.test",
                "title":"Guide",
                "content":"Source episode evidence"}},
            {"type":"url_citation",
                "url_citation":{"url":"https://large.test",
                "content":"界".repeat(7000)}},
            {"type":"url_citation",
                "url_citation":{"url":"https://missing.test"}}
        ]
    }}]});
    let result =
        serde_json::to_value(parse_research_response(&body).unwrap()).unwrap();
    assert_eq!(result["sources"][0]["content"], "Source episode evidence");
    assert_eq!(
        result["sources"][1]["content"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        6000
    );
    assert!(result["sources"][2].get("content").is_none());
}
#[test]
fn research_rejects_unexecuted_tool_calls() {
    for message in [
        serde_json::json!({"content":"<|tool_call_start|>\
             [google(query='show')]<|tool_call_end|>"}),
        serde_json::json!({"content":"Searching now",
             "tool_calls":[{"id":"call_1"}]}),
    ] {
        assert!(parse_research_response(&serde_json::json!({"choices":[{
            "finish_reason":"stop",
            "message":message
        }]}))
        .is_err());
    }
}
#[test]
fn search_uses_bounded_plugin_and_only_provider_citations() {
    let request = research_body(
        &ChatProvider::new("openrouter", false, "model"),
        &[ChatMessage {
            role: "user".into(),
            content: "series numbering".into(),
            cache: false,
        }],
    );
    assert_eq!(request["plugins"][0]["max_results"], 5);
    assert_eq!(request["plugins"][0]["engine"], "exa");
    let result = parse_research_response(&serde_json::json!({"choices":[{
        "finish_reason":"length",
        "message":{"content":"See https://invented.test","annotations":[
      {"type":"url_citation",
          "url_citation":{"url":"https://source.test","title":"Source"}},
      {"type":"url_citation",
          "url_citation":{"url":"https://source.test","title":"Duplicate"}},
      {"type":"url_citation",
          "url_citation":{"url":"javascript:alert(1)","title":"Unsafe"}}
    ]}}]}))
    .unwrap();
    assert!(result.truncated);
    assert_eq!(
        result.sources,
        vec![ResearchSource {
            url: "https://source.test".into(),
            title: "Source".into(),
            content: None
        }]
    );
}
