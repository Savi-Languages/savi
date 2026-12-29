use super::*;

/// Average interleaved `f32` frames down to mono, appending to `out`.
///
/// Mono halves every downstream cost and Whisper wants mono anyway, so both
/// adapters collapse channels at the edge — before the samples ever reach a
/// queue. Windows reaches the same place through [`decode_to_mono`], which
/// also has to widen integer PCM; macOS negotiates float and needs only this.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn downmix_interleaved(
    samples: &[f32],
    channels: usize,
    out: &mut Vec<f32>,
) {
    let channels = channels.max(1);
    for frame in samples.chunks_exact(channels) {
        out.push(frame.iter().sum::<f32>() / channels as f32);
    }
}

/// Average same-length planes (one channel each) down to mono, appending to
/// `out`. Truncates to the shortest plane. Only Core Audio delivers
/// non-interleaved buffer lists; WASAPI is always interleaved.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn downmix_planar(planes: &[Vec<f32>], out: &mut Vec<f32>) {
    let frames = planes.iter().map(Vec::len).min().unwrap_or(0);
    for i in 0..frames {
        let sum: f32 = planes.iter().map(|p| p[i]).sum();
        out.push(sum / planes.len() as f32);
    }
}

/// How a platform handed us its raw interleaved bytes.
///
/// macOS's tap format is negotiated as float32 and rejected otherwise, so
/// this exists for Windows, where the endpoint's shared-mode mix format is
/// whatever the driver says it is. Kept here (with the downmix) so the byte
/// arithmetic is exercised by the normal `cargo test` run on any machine —
/// getting it wrong produces noise, not a crash, which is exactly the sort of
/// bug that survives an untested platform module.
#[cfg(any(target_os = "windows", test))]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum SampleFormat {
    F32,
    I16,
    I32,
}

#[cfg(any(target_os = "windows", test))]
impl SampleFormat {
    pub(crate) fn bytes_per_sample(self) -> usize {
        match self {
            Self::F32 | Self::I32 => 4,
            Self::I16 => 2,
        }
    }
}

/// Decode an interleaved capture buffer to mono `f32` in [-1, 1], appending
/// to `out`. A trailing partial frame is dropped rather than guessed at.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn decode_to_mono(
    bytes: &[u8],
    format: SampleFormat,
    channels: usize,
    out: &mut Vec<f32>,
) {
    let channels = channels.max(1);
    let stride = format.bytes_per_sample() * channels;
    if stride == 0 {
        return;
    }
    for frame in bytes.chunks_exact(stride) {
        let mut sum = 0.0f32;
        for sample in frame.chunks_exact(format.bytes_per_sample()) {
            sum += match format {
                // Integer PCM is scaled by the format's full range, not by
                // i*::MAX: the negative rail is one step longer, and dividing
                // by MAX lets a full-scale negative sample exceed -1.0.
                SampleFormat::F32 => f32::from_le_bytes([
                    sample[0], sample[1], sample[2], sample[3],
                ]),
                SampleFormat::I16 => {
                    i16::from_le_bytes([sample[0], sample[1]]) as f32 / 32_768.0
                }
                SampleFormat::I32 => {
                    i32::from_le_bytes([
                        sample[0], sample[1], sample[2], sample[3],
                    ]) as f32
                        / 2_147_483_648.0
                }
            };
        }
        out.push(sum / channels as f32);
    }
}

/// How much audio one [`AudioChunk`] carries, as a divisor of the sample
/// rate: 10 → ~100 ms. Every adapter emits at this granularity (the fake
/// source included), so the VAD downstream sees one cadence whatever the OS
/// hands up — Core Audio's 512-frame IO buffers, WASAPI's 10 ms packets.
const CHUNK_DIVISOR: usize = 10;

/// Buffers whatever a platform capture thread delivers, in whatever sizes it
/// delivers it, and hands out ~100 ms mono [`AudioChunk`]s.
///
/// Shared rather than reimplemented per adapter: this is the one place that
/// decides chunk granularity, and a platform quietly disagreeing about it
/// would change VAD behaviour on that OS alone.
pub(crate) struct ChunkAssembler {
    pending: Vec<f32>,
}

impl ChunkAssembler {
    pub(crate) fn new() -> Self {
        Self {
            pending: Vec::new(),
        }
    }

    /// Forget any part-built chunk. Called on stop so a restarted source
    /// never welds audio from two sessions together.
    pub(crate) fn clear(&mut self) {
        self.pending.clear();
    }

    /// Drain everything the capture thread has queued, then emit a chunk once
    /// ~100 ms is in hand.
    pub(crate) fn poll(
        &mut self,
        rx: &std::sync::mpsc::Receiver<Vec<f32>>,
        sample_rate_hz: u32,
        source_app: Option<&str>,
    ) -> Option<AudioChunk> {
        while let Ok(buf) = rx.try_recv() {
            self.pending.extend_from_slice(&buf);
        }
        let min_samples = (sample_rate_hz as usize / CHUNK_DIVISOR).max(1);
        if self.pending.len() < min_samples {
            return None;
        }
        Some(AudioChunk {
            samples: std::mem::take(&mut self.pending),
            sample_rate_hz,
            source_app: source_app.map(str::to_owned),
            captured_at_ms: now_ms(),
        })
    }
}
