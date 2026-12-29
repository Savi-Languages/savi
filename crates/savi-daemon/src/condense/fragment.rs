use super::*;

/// ffmpeg flags that make an output a **fragmented** MP4 (CMAF).
///
/// A plain MP4 keeps one index for the whole file, so playing three seconds
/// out of the middle means having the whole file — which is why a review card
/// wanting one line had to pull an entire episode. A fragmented file is a
/// chain of independently decodable ~2s pieces after a 729-byte init segment,
/// so a client fetches the init, the index, and the two fragments it needs:
/// about 67 KB instead of 3 MB.
///
/// Stream-copy safe and verified lossless — decoded audio is identical from
/// sample 0, with 23 ms of trailing padding and +0.4% file size. It stays an
/// ordinary MP4 that plays in a plain `<audio>`, so this is not a bet on any
/// particular client strategy (MSE, range requests, a protocol handler); every
/// one of them gets cheaper.
///
/// 2 s fragments: ~32 KB each, which keeps per-clip waste low without bloating
/// the index or multiplying requests.
///
/// The output still needs its up-front `sidx` (0.76.6): every writer runs
/// [`index_in_place`] on the finished file. Not ffmpeg's `+global_sidx`,
/// whose per-fragment index outgrows what older clients read — see
/// `fmp4_index`.
pub(crate) const FRAGMENT_ARGS: &[&str] =
    &["-movflags", "+cmaf", "-frag_duration", "2000000"];

/// Does this MP4 already carry fragments (`moof`)?
///
/// Structural, rather than trusting a filename or a marker: a half-finished
/// migration must not be able to convince a later run that a plain file is
/// already done, or vice versa.
pub fn is_fragmented_mp4(bytes: &[u8]) -> bool {
    let mut off = 0usize;
    while off + 8 <= bytes.len() {
        let sz = u32::from_be_bytes([
            bytes[off],
            bytes[off + 1],
            bytes[off + 2],
            bytes[off + 3],
        ]) as usize;
        if &bytes[off + 4..off + 8] == b"moof" {
            return true;
        }
        if sz < 8 {
            return false;
        }
        off += sz;
    }
    false
}

/// Is this a fragmented MP4 that ALSO carries a `sidx` before its first
/// fragment — the format [`FRAGMENT_ARGS`] writes since 0.76.6? Structural, for
/// the same reason as [`is_fragmented_mp4`]: the migration that adds the index
/// must never be convinced by anything but the bytes that it is done.
pub fn is_indexed_fragmented_mp4(bytes: &[u8]) -> bool {
    let mut off = 0usize;
    let mut sidx = false;
    while off + 8 <= bytes.len() {
        let sz = u32::from_be_bytes([
            bytes[off],
            bytes[off + 1],
            bytes[off + 2],
            bytes[off + 3],
        ]) as usize;
        match &bytes[off + 4..off + 8] {
            b"sidx" => sidx = true,
            b"moof" => return sidx,
            _ => {}
        }
        if sz < 8 {
            return false;
        }
        off += sz;
    }
    false
}

/// Give a finished fragmented file its up-front `sidx`, in place. Best effort:
/// a file the inserter refuses stays as it is — still a valid fragmented MP4
/// that plays exactly as before, only without the index.
pub fn index_in_place(path: &Path) {
    let Ok(bytes) = fs::read(path) else { return };
    match crate::fmp4_index::insert_sidx(&bytes) {
        Ok(indexed) => {
            let tmp = path.with_extension("indexing.tmp");
            if fs::write(&tmp, &indexed)
                .and_then(|()| fs::rename(&tmp, path))
                .is_err()
            {
                let _ = fs::remove_file(&tmp);
            }
        }
        Err(crate::fmp4_index::IndexError::NotApplicable) => {}
        Err(crate::fmp4_index::IndexError::Unsupported(why)) => {
            eprintln!("savi: left an audio file unindexed ({why})");
        }
    }
}

/// Bring audio bytes to the current format — fragmented AND indexed —
/// losslessly.
///
/// Already current: returned as is. Fragmented without the index (0.29.0 –
/// 0.76.5): the `sidx` is inserted directly, no ffmpeg. Anything else (a plain
/// MP4, or a fragmented layout the inserter refuses): remuxed through ffmpeg,
/// stream-copied, then indexed. ffmpeg cannot remux MP4 through a pipe — the
/// muxer seeks — so that path goes via temp files rather than stdin/stdout.
pub fn fragment_audio_bytes(input: &[u8]) -> Result<Vec<u8>, CondenseError> {
    if is_indexed_fragmented_mp4(input) {
        return Ok(input.to_vec());
    }
    if let Ok(indexed) = crate::fmp4_index::insert_sidx(input) {
        return Ok(indexed);
    }
    let dir = std::env::temp_dir()
        .join(format!("savi-frag-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|e| io_err(&dir, e))?;
    let result = (|| {
        let src = dir.join("in.m4a");
        let dst = dir.join("out.m4a");
        fs::write(&src, input).map_err(|e| io_err(&src, e))?;
        let mut cmd = crate::proc::tool("ffmpeg");
        cmd.args(["-hide_banner", "-nostdin", "-y", "-i"])
            .arg(&src)
            .args(["-c", "copy"])
            .args(FRAGMENT_ARGS)
            .arg(&dst);
        run_ffmpeg(cmd)?;
        let out = fs::read(&dst).map_err(|e| io_err(&dst, e))?;
        crate::fmp4_index::insert_sidx(&out).map_err(|e| {
            CondenseError::Parse(format!(
                "could not index the remuxed audio: {e:?}"
            ))
        })
    })();
    let _ = fs::remove_dir_all(&dir);
    result
}
