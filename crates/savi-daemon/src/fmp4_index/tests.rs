use super::*;
use crate::condense::{is_fragmented_mp4, is_indexed_fragmented_mp4};

fn tool_on_path(tool: &str) -> bool {
    crate::proc::tool(tool)
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// An unindexed CMAF file of `secs` seconds, exactly as 0.29.0–0.76.5
/// wrote.
fn old_format(secs: u32) -> Vec<u8> {
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("old.m4a");
    let status = crate::proc::tool("ffmpeg")
        .args([
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
        ])
        .arg(format!("sine=f=440:d={secs}"))
        .args([
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-movflags",
            "+cmaf",
            "-frag_duration",
            "2000000",
        ])
        .arg(&out)
        .status()
        .unwrap();
    assert!(status.success());
    std::fs::read(out).unwrap()
}

fn pcm(bytes: &[u8]) -> Vec<u8> {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("x.m4a");
    std::fs::write(&p, bytes).unwrap();
    crate::proc::tool("ffmpeg")
        .args(["-v", "error", "-i"])
        .arg(&p)
        .args(["-f", "s16le", "-ac", "1", "-"])
        .output()
        .unwrap()
        .stdout
}

fn top_types(b: &[u8]) -> Vec<String> {
    children(b, 0, b.len())
        .unwrap()
        .iter()
        .map(|t| String::from_utf8_lossy(&t.typ).into_owned())
        .collect()
}

#[test]
fn a_long_episode_gets_a_grouped_index_old_clients_can_read_past() {
    if !tool_on_path("ffmpeg") {
        eprintln!(
            "skipping a_long_episode_gets_a_grouped_index_old_clients_\
             can_read_past: no ffmpeg"
        );
        return;
    }
    // 20 minutes = ~600 fragments: ffmpeg's per-fragment index would be
    // ~7 KB and push the first moof past an old client's 4 KB head read.
    let old = old_format(1200);
    let out = insert_sidx(&old).expect("index");
    assert!(is_indexed_fragmented_mp4(&out));
    let types = top_types(&out);
    assert_eq!(&types[..4], ["ftyp", "moov", "sidx", "moof"]);
    let first_moof = children(&out, 0, out.len()).unwrap()[3].at;
    assert!(
        first_moof < 4096,
        "first moof at {first_moof}: old clients read only the first 4 KB"
    );

    // Lossless: every original byte survives, in order, around the sidx —
    // except the mfra's moof offsets, which must now land on real moofs.
    let sidx_len = out.len() - old.len();
    assert_eq!(&out[..first_moof - sidx_len], &old[..first_moof - sidx_len]);
    let mfra = children(&out, 0, out.len())
        .unwrap()
        .into_iter()
        .find(|t| &t.typ == b"mfra")
        .unwrap();
    assert_eq!(
        &out[first_moof..mfra.at],
        &old[first_moof - sidx_len..mfra.at - sidx_len]
    );
    let tfra = child(&out, mfra, b"tfra").unwrap();
    let n = read_u32(&out, tfra.body() + 12).unwrap() as usize;
    let v = out[tfra.body()];
    let sizes = read_u32(&out, tfra.body() + 8).unwrap();
    let tail =
        (((sizes >> 4) & 3) + 1 + ((sizes >> 2) & 3) + 1 + (sizes & 3) + 1)
            as usize;
    let mut p = tfra.body() + 16;
    for _ in 0..n {
        let off = if v == 1 {
            read_u64(&out, p + 8).unwrap() as usize
        } else {
            read_u32(&out, p + 4).unwrap() as usize
        };
        assert_eq!(
            &out[off + 4..off + 8],
            b"moof",
            "tfra offset {off} no longer points at a moof"
        );
        p += if v == 1 { 16 } else { 8 } + tail;
    }
    assert_eq!(pcm(&out), pcm(&old), "the audio changed");
}

#[test]
fn the_index_covers_the_whole_duration() {
    if !tool_on_path("ffmpeg") || !tool_on_path("ffprobe") {
        eprintln!(
            "skipping the_index_covers_the_whole_duration: no \
             ffmpeg/ffprobe"
        );
        return;
    }
    let old = old_format(95);
    let out = insert_sidx(&old).unwrap();
    // Sum the sidx reference durations.
    let sidx = children(&out, 0, out.len())
        .unwrap()
        .into_iter()
        .find(|t| &t.typ == b"sidx")
        .unwrap();
    let ts = read_u32(&out, sidx.body() + 8).unwrap() as u64;
    let count =
        u16::from_be_bytes([out[sidx.body() + 30], out[sidx.body() + 31]])
            as usize;
    let total: u64 = (0..count)
        .map(|i| read_u32(&out, sidx.body() + 32 + 12 * i + 4).unwrap() as u64)
        .sum();
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("x.m4a");
    std::fs::write(&p, &out).unwrap();
    let probed =
        crate::condense::probe_duration_ms(&p).unwrap() as f64 / 1000.0;
    let indexed = total as f64 / ts as f64;
    assert!(
        (indexed - probed).abs() < 0.1,
        "sidx says {indexed}s, ffprobe {probed}s"
    );
}

#[test]
fn plain_and_already_indexed_files_are_not_applicable() {
    let plain =
        b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\x00\x00\x00\x08mdat";
    assert_eq!(insert_sidx(plain), Err(IndexError::NotApplicable));
    if !tool_on_path("ffmpeg") {
        return;
    }
    let indexed = insert_sidx(&old_format(10)).unwrap();
    assert_eq!(insert_sidx(&indexed), Err(IndexError::NotApplicable));
    assert!(is_fragmented_mp4(&indexed));
}

#[test]
fn malformed_input_is_refused_not_mangled() {
    assert!(matches!(insert_sidx(b""), Err(IndexError::NotApplicable)));
    assert!(matches!(
        insert_sidx(b"\x00\x00\x00\x00moov\x00\x00\x00\x08moof"),
        Err(_)
    ));
    let truncated =
        b"\x00\x00\x00\x0cftypM4A \x00\x00\x00\x08moov\x00\x00\x00\x40moof";
    assert!(matches!(
        insert_sidx(truncated),
        Err(IndexError::Unsupported(_))
    ));
}
