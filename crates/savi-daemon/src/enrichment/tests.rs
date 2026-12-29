use super::*;

// The provider fallback chain + keys moved to savi-cloud (SV-16); its
// ordering/retry/quota-fallthrough is tested there
// (crates/savi-cloud/src/ai.rs). Here we only guard the daemon's side: no
// relayed JWT → no cloud call.

/// A one-shot loopback stand-in for `POST /v2/ai/chat`.
///
/// Worth a real socket rather than a seam: the behaviour under test is
/// partly *parsing* the cloud's `truncated` field, which a hand-rolled fake
/// of `call_cloud` would assume rather than exercise. Serves exactly one
/// request, then the thread ends.
fn fake_cloud(body: serde_json::Value) -> String {
    crate::test_http::one_shot_json_cloud(move |_req| body.to_string())
}

#[test]
fn regeneration_sends_exact_prompt_and_rejects_incomplete_output() {
    let prompt = "Custom instruction\nKeep this literal: 教授";
    let base = crate::test_http::one_shot_json_cloud(move |req| {
        let body: serde_json::Value =
            serde_json::from_str(req.split("\r\n\r\n").nth(1).unwrap())
                .unwrap();
        assert_eq!(
            body["messages"][0]["content"],
            "Custom instruction\nKeep this literal: 教授"
        );
        serde_json::json!({"text": "{\"word_in_context\":\"career \
             goal\",\"sentence_in_context\":\"reported ambition\"}",
            "truncated":false})
        .to_string()
    });
    let cloud = Cloud {
        base_url: &base,
        jwt: "test",
    };
    assert_eq!(
        regenerate(&cloud, prompt)
            .unwrap()
            .word_in_context
            .as_deref(),
        Some("career goal")
    );
    let base = fake_cloud(serde_json::json!({"text":"{}", "truncated":false}));
    assert!(regenerate(
        &Cloud {
            base_url: &base,
            jwt: "test"
        },
        prompt
    )
    .is_none());
    let base = fake_cloud(serde_json::json!({"text":"{}", "truncated":true}));
    assert!(regenerate(
        &Cloud {
            base_url: &base,
            jwt: "test"
        },
        prompt
    )
    .is_none());
}

fn cached_files(dir: &std::path::Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(|e| {
            Some(e.ok()?.file_name().to_string_lossy().into_owned())
        })
        .collect()
}

fn explain_against(
    reply: serde_json::Value,
    cache: &std::path::Path,
) -> Option<String> {
    let base = fake_cloud(reply);
    let cloud = Cloud {
        base_url: &base,
        jwt: "test-jwt",
    };
    explain_word(
        &cloud,
        cache,
        &Selection::new("なんて".into(), None, "なんて言えばいい".into(), None)
            .unwrap(),
        &[],
        &[],
        None,
    )
}

/// `episode_gist` needs >= 10 lines to get past its early return.
fn gist_against(
    reply: serde_json::Value,
    cache: &std::path::Path,
) -> Option<String> {
    let base = fake_cloud(reply);
    let cloud = Cloud {
        base_url: &base,
        jwt: "test-jwt",
    };
    let lines: Vec<String> =
        (0..12).map(|i| format!("línea {i} del episodio")).collect();
    episode_gist(&cloud, cache, &lines)
}

#[test]
fn call_cloud_returns_none_without_a_jwt() {
    // A LAN-token caller (no signed-in identity) has no JWT to relay, so AI
    // is unavailable and the caller falls back — no network is attempted.
    let cloud = Cloud {
        base_url: "https://savi.example",
        jwt: "",
    };
    assert!(call_cloud(&cloud, user_message("hi"), 100, "fast").is_none());
    // And with no cloud configured, likewise None.
    let cloud = Cloud {
        base_url: "",
        jwt: "some-jwt",
    };
    assert!(call_cloud(&cloud, user_message("hi"), 100, "fast").is_none());
}

mod cache_policy;
mod card_enrichment;
mod segmentation;
