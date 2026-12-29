use super::fixtures::{app, get, post, send};
use super::*;

/// The gain row for one cutoff, as `(known, wordBox, new)`.
pub(super) fn gain_at(
    summary: &serde_json::Value,
    from_ms: i64,
) -> (u64, u64, u64) {
    let row = summary["gains"]
        .as_array()
        .expect("gains array")
        .iter()
        .find(|g| g["fromMs"] == from_ms)
        .unwrap_or_else(|| panic!("no window from {from_ms} in {summary}"));
    (
        row["known"].as_u64().unwrap(),
        row["wordBox"].as_u64().unwrap(),
        row["new"].as_u64().unwrap(),
    )
}

#[tokio::test]
async fn distribution_summary_counts_the_whole_vocabulary() {
    // The Words tab's headline row, the counterpart of Learning Time's
    // Total/Streak strip. It counts over the WHOLE vocabulary, not just the
    // banded part — a word too rare for the frequency list is still a word you
    // know, and a summary that quietly excluded it would contradict the word
    // list underneath it.
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let batch = serde_json::json!({
        "encounters": [
            {"id":"o1",
                "lang":"es",
                "surface":"banco",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 200 * DAY, "createdAtMs": now - 200 * DAY},
            {"id":"o2",
                "lang":"es",
                "surface":"banco",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 199 * DAY, "createdAtMs": now - 199 * DAY},
            {"id":"o3",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 150 * DAY, "createdAtMs": now - 150 * DAY},
            {"id":"n1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 2 * DAY, "createdAtMs": now - 2 * DAY}
        ]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (_, dist) = send(&app, get("/v2/words/es/distribution")).await;
    let s = &dist["summary"];
    assert_eq!(s["tracked"], 3, "three distinct lemmas: {s}");
    assert_eq!(s["wordBox"], 1, "banco has two exposures");
    assert_eq!(s["new"], 2, "perro and nube have one each");
    assert_eq!(
        s["known"], 0,
        "passive exposure this sparse is not maturity"
    );

    // The counts must agree with the word list, or the summary is lying about
    // the rows directly beneath it.
    let (_, list) = send(&app, get("/v2/words/es/list?limit=200")).await;
    assert_eq!(list["total"], s["tracked"]);
}

#[tokio::test]
async fn gains_report_bucket_ENTRIES_across_every_window() {
    // The gains row (founder request): "new known / learning / seen once in
    // the selected period", with 1d/7d/30d/90d all served in one response so
    // the selector needs no refetch.
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    // "perro": met twice long ago → word_box, and unchanged since. Movement
    // in NO window, which is the property a membership-based count gets wrong.
    // "nube": first met 3 days ago → entered `new` inside 7d but not 1d.
    let batch = serde_json::json!({
        "encounters": [
            {"id":"p1",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 200 * DAY, "createdAtMs": now - 200 * DAY},
            {"id":"p2",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 199 * DAY, "createdAtMs": now - 199 * DAY},
            {"id":"n1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
             "occurredAtMs": now - 3 * DAY, "createdAtMs": now - 3 * DAY}
        ]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    // Explicit cutoffs, as a real client sends: local midnights it computed.
    let cutoffs = [now - DAY, now - 7 * DAY, now - 30 * DAY, now - 90 * DAY];
    let joined = cutoffs
        .iter()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let (_, dist) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={joined}")),
    )
    .await;
    let s = &dist["summary"];
    assert_eq!(
        s["gains"].as_array().unwrap().len(),
        4,
        "every window ships in one response: {s}"
    );

    let at = |days: i64| gain_at(s, now - days * DAY);
    assert_eq!(at(1), (0, 0, 0), "nothing moved today");
    assert_eq!(at(7), (0, 0, 1), "nube entered `new` three days ago");
    assert_eq!(at(30), (0, 0, 1));
    // perro settled into word_box 200 days ago, so even the widest window here
    // sees no movement for it — membership would have counted it every time.
    assert_eq!(at(90), (0, 0, 1), "perro has not MOVED in 90 days");

    // Now meet nube a second time: it LEAVES `new` and ENTERS word_box. It
    // must count once, as learning — not twice, and not as `new` any more.
    let (status, _) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"n2",
                        "lang":"es",
                        "surface":"nube",
                        "reading":null,
                        "pos":null,
                    "source":null,
                        "occurredAtMs": now - 3600_000,
                     "createdAtMs": now - 3600_000
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, after) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={joined}")),
    )
    .await;
    let s = &after["summary"];
    let at = |days: i64| gain_at(s, now - days * DAY);
    assert_eq!(at(1), (0, 1, 0), "moved to learning within the day");
    assert_eq!(at(7), (0, 1, 0), "counted once, as its CURRENT bucket");
}

#[tokio::test]
async fn a_long_ago_graduation_is_not_counted_as_this_weeks_progress() {
    // The gain figure compares two runs of the FULL bucket rule. An earlier
    // version compared today's (explicit evidence ∪ mature) against the
    // window start's (mature only), so a word marked known years ago counted
    // as newly known every single week — a progress number that congratulated
    // the user for standing still.
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    let batch = serde_json::json!({
        "encounters": [{
            "id":"e1",
                "lang":"es",
                "surface":"perro",
                "reading":null,
                "pos":null,
                "source":null,
            "occurredAtMs": now - 400 * DAY, "createdAtMs": now - 400 * DAY
        }],
        "actions": [{
            "id":"mk-old",
                "kind":"marked_known",
                "lang":"es",
                "lemma":"perro",
                "pos":null,
            "source":null,"intervalDays":null,
            "occurredAtMs": now - 300 * DAY, "createdAtMs": now - 300 * DAY
        }]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let joined = [1i64, 7, 30, 90]
        .iter()
        .map(|d| (now - d * DAY).to_string())
        .collect::<Vec<_>>()
        .join(",");
    let (_, dist) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={joined}")),
    )
    .await;
    let s = &dist["summary"];
    assert_eq!(s["known"], 1, "still known, of course");
    for days in [1, 7, 30, 90] {
        assert_eq!(
            gain_at(s, now - days * DAY),
            (0, 0, 0),
            "learned 300 days ago, not in {days}d: {s}"
        );
    }
}

#[tokio::test]
async fn gains_measure_from_the_cutoffs_the_client_asks_for() {
    // The founder saw "yesterday's data" under a chip labelled Today. The
    // windows were `now - days*24h` — ROLLING hours — so at 23:00 the "today"
    // window reached back into yesterday evening. A local day is a calendar
    // fact and this server does no calendar arithmetic, so the client now
    // computes its own local midnights and sends them.
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();

    // A word met 20 hours ago: inside a rolling 24h window, OUTSIDE a local
    // day that began 6 hours ago. That difference is the whole bug.
    let midnight = now - 6 * 3_600_000;
    let batch = serde_json::json!({
        "encounters": [{
            "id":"y1",
                "lang":"es",
                "surface":"nube",
                "reading":null,
                "pos":null,
                "source":null,
            "occurredAtMs": now - 20 * 3_600_000,
             "createdAtMs": now - 20 * 3_600_000
        }]
    });
    let (status, body) = send(&app, post("/v2/events", batch)).await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (_, dist) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={midnight}")),
    )
    .await;
    let s = &dist["summary"];
    assert_eq!(
        s["gains"].as_array().unwrap().len(),
        1,
        "one cutoff asked, one returned"
    );
    assert_eq!(
        gain_at(s, midnight),
        (0, 0, 0),
        "yesterday evening is not today"
    );

    // The rolling window would have counted it — proving the two differ, so
    // the test isn't vacuous.
    let (_, rolling) = send(
        &app,
        get(&format!(
            "/v2/words/es/distribution?gainsFrom={}",
            now - DAY
        )),
    )
    .await;
    assert_eq!(gain_at(&rolling["summary"], now - DAY), (0, 0, 1));
}

#[tokio::test]
async fn gains_accept_several_cutoffs_and_echo_each_one_back() {
    let app = app();
    const DAY: i64 = 86_400_000;
    let now = savi_core::event::now_ms();
    let cutoffs = [now - DAY, now - 7 * DAY, now - 30 * DAY, now - 90 * DAY];
    let joined = cutoffs
        .iter()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(",");

    let (status, dist) = send(
        &app,
        get(&format!("/v2/words/es/distribution?gainsFrom={joined}")),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let rows = dist["summary"]["gains"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    // Echoed verbatim and in order: the client matches rows to its own labels
    // by this field, so a reordered or rounded value would mislabel the UI.
    for (row, expected) in rows.iter().zip(cutoffs) {
        assert_eq!(row["fromMs"], expected);
    }

    let (status, _) =
        send(&app, get("/v2/words/es/distribution?gainsFrom=notanumber")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}
