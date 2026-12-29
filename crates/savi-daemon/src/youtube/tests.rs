use super::*;

// ── URL parsing ──────────────────────────────────────────────────────

#[test]
fn extracts_id_from_every_common_url_shape() {
    for input in [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "http://youtube.com/watch?v=dQw4w9WgXcQ",
        "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ",
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",
        "https://www.youtube.com/live/dQw4w9WgXcQ",
        "https://www.youtube.com/embed/dQw4w9WgXcQ",
        "https://www.youtube.com/v/dQw4w9WgXcQ",
        "www.youtube.com/watch?v=dQw4w9WgXcQ",
        "dQw4w9WgXcQ",
        "  https://www.youtube.com/watch?v=dQw4w9WgXcQ  ",
    ] {
        assert_eq!(
            extract_video_id(input).unwrap(),
            "dQw4w9WgXcQ",
            "input: {input}"
        );
    }
}

#[test]
fn reads_v_param_regardless_of_position_and_ignores_playlist() {
    let id = extract_video_id(concat!(
        "https://www.youtube.com/watch",
        "?list=PLabc&v=dQw4w9WgXcQ&index=3&t=42s"
    ))
    .unwrap();
    assert_eq!(id, "dQw4w9WgXcQ", "`v` must be found after other params");
}

#[test]
fn keeps_ids_with_leading_dash_but_never_lets_them_start_a_filename() {
    // Real video ids can begin with `-`, which would read as a flag.
    let id = extract_video_id("https://youtu.be/-wtIMTCHWuI").unwrap();
    assert_eq!(id, "-wtIMTCHWuI");
    assert_eq!(default_episode_id(&id), "yt--wtIMTCHWuI");
    assert!(!default_episode_id(&id).starts_with('-'));
}

#[test]
fn rejects_non_youtube_and_malformed_inputs() {
    for input in [
        "",
        "   ",
        "https://vimeo.com/watch?v=dQw4w9WgXcQ",
        "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=tooshort",
        "https://www.youtube.com/watch?v=waaaaaaaaaaytoolong",
        "https://www.youtube.com/playlist?list=PLabc",
        "https://www.youtube.com/@channel",
        "https://youtu.be/",
        "dQw4w9WgXc",   // 10 chars
        "dQw4w9WgXcQ!", // invalid char
        "--write-subs",
        "file:///etc/passwd",
        "https://evil.com/?x=https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ] {
        assert!(
            matches!(
                extract_video_id(input),
                Err(YoutubeError::NotAYoutubeUrl(_))
            ),
            "should reject: {input:?}"
        );
    }
}

#[test]
fn a_lookalike_host_cannot_impersonate_youtube() {
    // `youtube.com.evil.test` must not match, and credentials in the
    // authority must not let `youtube.com` appear in the userinfo.
    assert!(extract_video_id(
        "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ"
    )
    .is_err());
    assert_eq!(
        extract_video_id("https://youtube.com@evil.test/watch?v=dQw4w9WgXcQ")
            .ok(),
        None,
        "userinfo host must be the part after @"
    );
}

#[test]
fn canonical_url_is_built_from_the_id_alone() {
    assert_eq!(
        canonical_url("dQw4w9WgXcQ"),
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
}

// ── Metadata parsing ─────────────────────────────────────────────────

fn meta_json() -> &'static str {
    concat!(
        r#"{"#,
        "\n",
        r#"            "id": "abc12345678","#,
        "\n",
        r#"            "title": "Nihongo no Ressun","#,
        "\n",
        r#"            "duration": 1234.5,"#,
        "\n",
        r#"            "language": "ja","#,
        "\n",
        r#"            "subtitles": { "ja": [{"ext": "vtt"}], "en": "#,
        r#"[{"ext": "vtt"}], "live_chat": [] },"#,
        "\n",
        r#"            "automatic_captions": { "ja": [{"ext": "vtt"}], "#,
        r#""fr": [{"ext": "vtt"}] }"#,
        "\n",
        r#"        }"#,
    )
}

fn meta_with(
    language: Option<&str>,
    manual: &[&str],
    auto: &[&str],
) -> VideoMeta {
    VideoMeta {
        id: "abc12345678".into(),
        title: None,
        duration_ms: None,
        language: language.map(str::to_string),
        manual_langs: manual.iter().map(|s| s.to_string()).collect(),
        auto_langs: auto.iter().map(|s| s.to_string()).collect(),
    }
}

fn cue(start_ms: i64, end_ms: i64, text: &str) -> SubtitleLine {
    SubtitleLine {
        index: 0,
        start_ms,
        end_ms,
        text: text.into(),
    }
}

fn texts(lines: &[SubtitleLine]) -> Vec<&str> {
    lines.iter().map(|l| l.text.as_str()).collect()
}

mod metadata;
mod rolling_captions;
mod tracks;
