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

mod boxes;

use boxes::{
    child, children, fragment_duration, fragment_start, read_u32, read_u64,
    Box_,
};

/// At most this many references: 32 + 12 × 200 = 2.4 KB of index.
pub const MAX_REFS: usize = 200;

#[derive(Debug, PartialEq, Eq)]
pub enum IndexError {
    /// Not a fragmented MP4, or already indexed — nothing to do here.
    NotApplicable,
    /// A layout this inserter does not handle safely; the input is untouched.
    Unsupported(&'static str),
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
mod tests;
