//! Give a fragmented MP4 (CMAF) an up-front `sidx` segment index.
//!
//! CMAF writes its `moov` before the length is known, so it says duration 0,
//! and its only index (`mfra`) sits at the END, where a streaming reader never
//! looks. Without an index up front, Chrome on Android grows the duration as
//! fragments arrive and clamps every seek to what it has read; desktop Chrome
//! waits for the whole file before reporting any metadata. With one, both know
//! the full duration from the first few KB and seek by fetching from the right
//! fragment. (The re-listen player itself now streams through MSE —
//! packages/ui `streamingAudio.ts` — and reads the length from this `sidx`;
//! the index matters to any plain `<audio src>` reader.)
//!
//! Why not ffmpeg's `-movflags +global_sidx`: it writes one reference per
//! fragment, ~12 bytes per 2 s, so a 30-minute episode carries an 11 KB index.
//! Clients up to 0.76.5 read the first 4 KB to find the first fragment for
//! review clips; past ~9 minutes they would no longer find it and fall back to
//! text-to-speech. So the index here is GROUPED: at most [`MAX_REFS`]
//! references, each spanning consecutive fragments — standard ISO/IEC 14496-12
//! (a subsegment may hold several fragments). Init plus index stays under
//! ~3 KB for any length; a seek lands at most one group (a few fragments) early
//! and reads forward.
//!
//! Lossless by construction: every original byte is kept, in order. The box is
//! inserted between `moov` and the first `moof`, and the trailing `mfra`'s
//! absolute `moof` offsets are shifted by its size. Fragment-internal offsets
//! are moof-relative in CMAF (`default-base-is-moof`); a file that uses an
//! absolute `base-data-offset` is refused rather than broken.

/// At most this many references: 32 + 12 × 200 = 2.4 KB of index.
pub const MAX_REFS: usize = 200;

#[derive(Debug, PartialEq, Eq)]
pub enum IndexError {
    /// Not a fragmented MP4, or already indexed — nothing to do here.
    NotApplicable,
    /// A layout this inserter does not handle safely; the input is untouched.
    Unsupported(&'static str),
}

#[derive(Clone, Copy)]
struct Box_ {
    typ: [u8; 4],
    at: usize,
    header: usize,
    size: usize,
}

impl Box_ {
    fn end(&self) -> usize {
        self.at + self.size
    }
    fn body(&self) -> usize {
        self.at + self.header
    }
}

fn read_u32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4)
        .map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn read_u64(b: &[u8], at: usize) -> Option<u64> {
    b.get(at..at + 8)
        .map(|s| u64::from_be_bytes(s.try_into().unwrap()))
}

/// The boxes directly inside `[from, to)`. `None` on any malformed size.
fn children(b: &[u8], from: usize, to: usize) -> Option<Vec<Box_>> {
    let mut out = Vec::new();
    let mut off = from;
    while off + 8 <= to {
        let size32 = read_u32(b, off)? as usize;
        let typ: [u8; 4] = b[off + 4..off + 8].try_into().unwrap();
        let (size, header) = match size32 {
            0 => (to - off, 8),
            1 => (read_u64(b, off + 8)? as usize, 16),
            n => (n, 8),
        };
        if size < header || off + size > to {
            return None;
        }
        out.push(Box_ {
            typ,
            at: off,
            header,
            size,
        });
        off += size;
    }
    (off == to).then_some(out)
}

fn child(b: &[u8], parent: Box_, typ: &[u8; 4]) -> Option<Box_> {
    children(b, parent.body(), parent.end())?
        .into_iter()
        .find(|c| &c.typ == typ)
}

/// `tfdt` base media decode time of a `moof`'s (single) track fragment.
fn fragment_start(b: &[u8], moof: Box_) -> Result<u64, IndexError> {
    let traf = child(b, moof, b"traf")
        .ok_or(IndexError::Unsupported("moof without traf"))?;
    let tfhd = child(b, traf, b"tfhd")
        .ok_or(IndexError::Unsupported("traf without tfhd"))?;
    let flags = read_u32(b, tfhd.body())
        .ok_or(IndexError::Unsupported("short tfhd"))?
        & 0x00ff_ffff;
    if flags & 0x1 != 0 {
        // An absolute base-data-offset would point at the wrong bytes once
        // everything after moov moves.
        return Err(IndexError::Unsupported("absolute base-data-offset"));
    }
    let tfdt = child(b, traf, b"tfdt")
        .ok_or(IndexError::Unsupported("traf without tfdt"))?;
    let version = b[tfdt.body()];
    let at = tfdt.body() + 4;
    let t = if version == 1 {
        read_u64(b, at)
    } else {
        read_u32(b, at).map(u64::from)
    };
    t.ok_or(IndexError::Unsupported("short tfdt"))
}

/// Total sample duration of a `moof`'s track fragment, in media ticks.
fn fragment_duration(
    b: &[u8],
    moof: Box_,
    trex_default: Option<u32>,
) -> Result<u64, IndexError> {
    let bad = IndexError::Unsupported("unreadable trun");
    let traf = child(b, moof, b"traf")
        .ok_or(IndexError::Unsupported("moof without traf"))?;
    let tfhd = child(b, traf, b"tfhd")
        .ok_or(IndexError::Unsupported("traf without tfhd"))?;
    let tf_flags = read_u32(b, tfhd.body())
        .ok_or(IndexError::Unsupported("short tfhd"))?
        & 0x00ff_ffff;
    let mut p = tfhd.body() + 8; // version/flags + track_ID
    let mut default_dur = trex_default;
    if tf_flags & 0x1 != 0 {
        p += 8;
    }
    if tf_flags & 0x2 != 0 {
        p += 4;
    }
    if tf_flags & 0x8 != 0 {
        default_dur =
            Some(read_u32(b, p).ok_or(IndexError::Unsupported("short tfhd"))?);
    }
    let mut total = 0u64;
    for trun in children(b, traf.body(), traf.end())
        .ok_or(IndexError::Unsupported("bad traf"))?
    {
        if &trun.typ != b"trun" {
            continue;
        }
        let flags = read_u32(b, trun.body())
            .ok_or(IndexError::Unsupported("short trun"))?
            & 0x00ff_ffff;
        let count = read_u32(b, trun.body() + 4)
            .ok_or(IndexError::Unsupported("short trun"))?;
        let mut q = trun.body() + 8;
        if flags & 0x1 != 0 {
            q += 4;
        }
        if flags & 0x4 != 0 {
            q += 4;
        }
        for _ in 0..count {
            let dur = if flags & 0x100 != 0 {
                let d = read_u32(b, q)
                    .ok_or(IndexError::Unsupported("short trun"))?;
                q += 4;
                d
            } else {
                default_dur
                    .ok_or(IndexError::Unsupported("no sample duration"))?
            };
            for bit in [0x200, 0x400, 0x800] {
                if flags & bit != 0 {
                    q += 4;
                }
            }
            if q > trun.end() {
                return Err(bad);
            }
            total += u64::from(dur);
        }
    }
    Ok(total)
}

/// Return a copy of a fragmented MP4 with a grouped `sidx` inserted after its
/// `moov`. [`IndexError::NotApplicable`] for a plain or already-indexed file.
pub fn insert_sidx(b: &[u8]) -> Result<Vec<u8>, IndexError> {
    let tops = children(b, 0, b.len())
        .ok_or(IndexError::Unsupported("malformed top-level boxes"))?;
    let first_moof = tops
        .iter()
        .position(|t| &t.typ == b"moof")
        .ok_or(IndexError::NotApplicable)?;
    if tops[..first_moof].iter().any(|t| &t.typ == b"sidx") {
        return Err(IndexError::NotApplicable);
    }
    let moov_i = tops[..first_moof]
        .iter()
        .position(|t| &t.typ == b"moov")
        .ok_or(IndexError::Unsupported("no moov before the fragments"))?;
    let moov = tops[moov_i];
    let traks: Vec<Box_> = children(b, moov.body(), moov.end())
        .ok_or(IndexError::Unsupported("bad moov"))?
        .into_iter()
        .filter(|c| &c.typ == b"trak")
        .collect();
    if traks.len() != 1 {
        return Err(IndexError::Unsupported("not exactly one track"));
    }
    let trak = traks[0];
    let tkhd =
        child(b, trak, b"tkhd").ok_or(IndexError::Unsupported("no tkhd"))?;
    let tkhd_v = b[tkhd.body()];
    let track_id =
        read_u32(b, tkhd.body() + 4 + if tkhd_v == 1 { 16 } else { 8 })
            .ok_or(IndexError::Unsupported("short tkhd"))?;
    let mdhd = child(b, trak, b"mdia")
        .and_then(|m| child(b, m, b"mdhd"))
        .ok_or(IndexError::Unsupported("no mdhd"))?;
    let mdhd_v = b[mdhd.body()];
    let timescale =
        read_u32(b, mdhd.body() + 4 + if mdhd_v == 1 { 16 } else { 8 })
            .filter(|t| *t > 0)
            .ok_or(IndexError::Unsupported("no timescale"))?;
    let trex_default = child(b, moov, b"mvex")
        .and_then(|m| child(b, m, b"trex"))
        // v/f, track_ID, desc_index, duration
        .and_then(|t| read_u32(b, t.body() + 12));

    // Fragments: (moof offset, end of its mdat, start time). Anything other
    // than moof+mdat pairs between the first moof and the end (bar a trailing
    // mfra / free) is a layout we do not know.
    let mut frags: Vec<(usize, usize, u64)> = Vec::new();
    let mut last_moof = None;
    let mut mfra = None;
    let mut i = first_moof;
    while i < tops.len() {
        let t = tops[i];
        match &t.typ {
            b"moof" => {
                let mdat = tops
                    .get(i + 1)
                    .filter(|m| &m.typ == b"mdat")
                    .ok_or(IndexError::Unsupported("moof without mdat"))?;
                frags.push((t.at, mdat.end(), fragment_start(b, t)?));
                last_moof = Some(t);
                i += 2;
            }
            b"mfra" => {
                mfra = Some(t);
                i += 1;
            }
            b"free" | b"skip" | b"udta" => i += 1,
            _ => {
                return Err(IndexError::Unsupported(
                    "unexpected box among the fragments",
                ))
            }
        }
    }
    let last_moof = last_moof.ok_or(IndexError::NotApplicable)?;
    let end_ticks = frags.last().unwrap().2
        + fragment_duration(b, last_moof, trex_default)?;

    let group = frags.len().div_ceil(MAX_REFS);
    let groups: Vec<&[(usize, usize, u64)]> = frags.chunks(group).collect();
    let mut refs = Vec::with_capacity(groups.len());
    for (gi, g) in groups.iter().enumerate() {
        let size = g.last().unwrap().1 - g[0].0;
        let next = groups.get(gi + 1).map(|n| n[0].2).unwrap_or(end_ticks);
        let duration = next
            .checked_sub(g[0].2)
            .ok_or(IndexError::Unsupported("fragment times go backwards"))?;
        if size >= 1 << 31 || duration > u64::from(u32::MAX) {
            return Err(IndexError::Unsupported(
                "group too large for a sidx reference",
            ));
        }
        refs.push((size as u32, duration as u32));
    }

    // sidx v1: 64-bit earliest_presentation_time and first_offset (0: the
    // first referenced moof follows this box directly).
    let mut sidx = Vec::with_capacity(36 + 12 * refs.len());
    let size = 8 + 4 + 4 + 4 + 8 + 8 + 2 + 2 + 12 * refs.len();
    sidx.extend_from_slice(&(size as u32).to_be_bytes());
    sidx.extend_from_slice(b"sidx");
    sidx.extend_from_slice(&0x0100_0000u32.to_be_bytes()); // version 1, flags 0
    sidx.extend_from_slice(&track_id.to_be_bytes());
    sidx.extend_from_slice(&timescale.to_be_bytes());
    sidx.extend_from_slice(&frags[0].2.to_be_bytes());
    sidx.extend_from_slice(&0u64.to_be_bytes());
    sidx.extend_from_slice(&0u16.to_be_bytes());
    sidx.extend_from_slice(&(refs.len() as u16).to_be_bytes());
    for (size, duration) in refs {
        // reference_type 0: media
        sidx.extend_from_slice(&(size & 0x7fff_ffff).to_be_bytes());
        sidx.extend_from_slice(&duration.to_be_bytes());
        // starts_with_SAP = 1, SAP_type = 1 (every AAC frame is a sync sample).
        sidx.extend_from_slice(&((1u32 << 31) | (1 << 28)).to_be_bytes());
    }
    let delta = sidx.len();
    // first_offset 0 says the first referenced moof directly follows the sidx.
    if moov_i + 1 != first_moof {
        return Err(IndexError::Unsupported(
            "boxes between moov and the fragments",
        ));
    }
    let insert_at = moov.end();

    let mut out = Vec::with_capacity(b.len() + delta);
    out.extend_from_slice(&b[..insert_at]);
    out.extend_from_slice(&sidx);
    out.extend_from_slice(&b[insert_at..]);

    // Shift the mfra's absolute moof offsets (it moved by `delta` too).
    if let Some(mfra) = mfra {
        let mfra_at = mfra.at + delta;
        let moved = Box_ {
            at: mfra_at,
            ..mfra
        };
        for tfra in children(&out, moved.body(), moved.end())
            .ok_or(IndexError::Unsupported("bad mfra"))?
        {
            if &tfra.typ != b"tfra" {
                continue;
            }
            let v = out[tfra.body()];
            let sizes = read_u32(&out, tfra.body() + 8)
                .ok_or(IndexError::Unsupported("short tfra"))?;
            let tail = (((sizes >> 4) & 3)
                + 1
                + ((sizes >> 2) & 3)
                + 1
                + (sizes & 3)
                + 1) as usize;
            let n = read_u32(&out, tfra.body() + 12)
                .ok_or(IndexError::Unsupported("short tfra"))?
                as usize;
            let mut p = tfra.body() + 16;
            for _ in 0..n {
                if v == 1 {
                    let off = read_u64(&out, p + 8)
                        .ok_or(IndexError::Unsupported("short tfra"))?;
                    out[p + 8..p + 16]
                        .copy_from_slice(&(off + delta as u64).to_be_bytes());
                    p += 16 + tail;
                } else {
                    let off = read_u32(&out, p + 4)
                        .ok_or(IndexError::Unsupported("short tfra"))?;
                    let shifted = u32::try_from(u64::from(off) + delta as u64)
                        .map_err(|_| {
                            IndexError::Unsupported("tfra offset overflow")
                        })?;
                    out[p + 4..p + 8].copy_from_slice(&shifted.to_be_bytes());
                    p += 8 + tail;
                }
                if p > tfra.end() {
                    return Err(IndexError::Unsupported("short tfra"));
                }
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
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
        assert_eq!(
            &out[..first_moof - sidx_len],
            &old[..first_moof - sidx_len]
        );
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
            .map(|i| {
                read_u32(&out, sidx.body() + 32 + 12 * i + 4).unwrap() as u64
            })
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
}
