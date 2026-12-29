use super::*;

#[derive(Clone, Copy)]
pub(super) struct Box_ {
    pub(super) typ: [u8; 4],
    pub(super) at: usize,
    header: usize,
    size: usize,
}

impl Box_ {
    pub(super) fn end(&self) -> usize {
        self.at + self.size
    }
    pub(super) fn body(&self) -> usize {
        self.at + self.header
    }
}

pub(super) fn read_u32(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4)
        .map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

pub(super) fn read_u64(b: &[u8], at: usize) -> Option<u64> {
    b.get(at..at + 8)
        .map(|s| u64::from_be_bytes(s.try_into().unwrap()))
}

/// The boxes directly inside `[from, to)`. `None` on any malformed size.
pub(super) fn children(b: &[u8], from: usize, to: usize) -> Option<Vec<Box_>> {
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

pub(super) fn child(b: &[u8], parent: Box_, typ: &[u8; 4]) -> Option<Box_> {
    children(b, parent.body(), parent.end())?
        .into_iter()
        .find(|c| &c.typ == typ)
}

/// `tfdt` base media decode time of a `moof`'s (single) track fragment.
pub(super) fn fragment_start(b: &[u8], moof: Box_) -> Result<u64, IndexError> {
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
pub(super) fn fragment_duration(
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
