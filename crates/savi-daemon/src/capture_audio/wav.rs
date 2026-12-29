use super::*;

/// Bytes of audio data between size patches: ~5 s at 48 kHz mono i16. ffmpeg
/// tolerates a stale RIFF size, so a daemon crash mid-segment still leaves a
/// decodable file — the same crash posture the webm append path had.
const PATCH_EVERY_BYTES: u64 = 480_000;

pub(crate) const WAV_HEADER_BYTES: u64 = 44;

/// Minimal mono 16-bit PCM wav writer with incrementally-patched sizes.
/// Mono i16 halves disk versus f32 (~345 MB/h at 48 kHz); the working files
/// are temporaries deleted at capture finish.
pub struct WavWriter {
    file: std::fs::File,
    data_bytes: u64,
    since_patch: u64,
}

impl WavWriter {
    pub fn create(path: &Path, sample_rate_hz: u32) -> std::io::Result<Self> {
        let mut file = match std::fs::File::create_new(path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let file =
                    std::fs::OpenOptions::new().write(true).open(path)?;
                if file.metadata()?.len() != 0 {
                    return Err(e);
                }
                file
            }
            Err(e) => return Err(e),
        };
        let byte_rate = sample_rate_hz * 2; // mono, 2 bytes/sample
        let mut header = Vec::with_capacity(WAV_HEADER_BYTES as usize);
        header.extend_from_slice(b"RIFF");
        header.extend_from_slice(&0u32.to_le_bytes()); // riff size, patched
        header.extend_from_slice(b"WAVE");
        header.extend_from_slice(b"fmt ");
        header.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
        header.extend_from_slice(&1u16.to_le_bytes()); // PCM
        header.extend_from_slice(&1u16.to_le_bytes()); // mono
        header.extend_from_slice(&sample_rate_hz.to_le_bytes());
        header.extend_from_slice(&byte_rate.to_le_bytes());
        header.extend_from_slice(&2u16.to_le_bytes()); // block align
        header.extend_from_slice(&16u16.to_le_bytes()); // bits/sample
        header.extend_from_slice(b"data");
        header.extend_from_slice(&0u32.to_le_bytes()); // data size, patched
        file.write_all(&header)?;
        Ok(Self {
            file,
            data_bytes: 0,
            since_patch: 0,
        })
    }

    pub fn append(&mut self, samples: &[f32]) -> std::io::Result<()> {
        let mut bytes = Vec::with_capacity(samples.len() * 2);
        for s in samples {
            let v = (s.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        self.file.write_all(&bytes)?;
        self.data_bytes += bytes.len() as u64;
        self.since_patch += bytes.len() as u64;
        if self.since_patch >= PATCH_EVERY_BYTES {
            self.patch_sizes()?;
        }
        Ok(())
    }

    fn patch_sizes(&mut self) -> std::io::Result<()> {
        let riff = (self.data_bytes + WAV_HEADER_BYTES - 8) as u32;
        let data = self.data_bytes as u32;
        self.file.seek(SeekFrom::Start(4))?;
        self.file.write_all(&riff.to_le_bytes())?;
        self.file.seek(SeekFrom::Start(40))?;
        self.file.write_all(&data.to_le_bytes())?;
        self.file.seek(SeekFrom::End(0))?;
        self.since_patch = 0;
        Ok(())
    }

    /// Patch final sizes and close. Returns the file's total byte size.
    pub fn finalize(mut self) -> std::io::Result<u64> {
        self.patch_sizes()?;
        self.file.flush()?;
        Ok(WAV_HEADER_BYTES + self.data_bytes)
    }
}

// ── The engine ───────────────────────────────────────────────────────────
