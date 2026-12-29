use super::*;

pub(super) fn line(text: &str) -> savi_cloud::watch_review::SaveItem {
    serde_json::from_value(serde_json::json!({
        "lang":"ja",
        "episodeId":"test:1",
        "lineStartMs":1000,
        "lineEndMs":3000,
        "lineText":text,
        "focus":"",
        "meaning":"",
        "reason":"",
        "kind":"hover",
        "dwellMs":1800
    }))
    .unwrap()
}

pub(super) async fn enable(s: &dyn Store, user: &str) {
    for key in [
        "saviBackgroundReview",
        "saviSavePausedHovers",
        "saviAutoAdmit",
    ] {
        s.put_setting(user, key, true.into(), 1).await.unwrap();
    }
    s.put_setting(user, "saviDailyAdmissions", 20.into(), 1)
        .await
        .unwrap();
}

pub(super) fn analysis(text: &str) -> Analysis {
    let a = savi_core::analyzer::AnalyzerRegistry::new();
    let cs = candidates(&a, text);
    let c = cs
        .iter()
        .find(|c| c.point.forms.iter().any(|f| f == "食べる"))
        .unwrap();
    Analysis {
        targets: vec![Target {
            familiarity:
                savi_cloud::review_pipeline::Familiarity::LikelyUnfamiliar,
            point: c.point.clone(),
            quote: c.quote.clone(),
            reason: "The eating meaning in this sentence".into(),
            covered_by: None,
        }],
        ..Default::default()
    }
}
