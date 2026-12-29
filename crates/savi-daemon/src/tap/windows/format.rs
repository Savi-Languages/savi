use super::*;

/// `WAVE_FORMAT_*` tags we care about. Not in the `windows` crate's audio
/// module (they live in mmreg.h, which it does not project), and small enough
/// that naming them here beats pulling another feature in.
pub(super) const WAVE_FORMAT_PCM: u16 = 1;

pub(super) const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;

pub(super) const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;

/// The two `KSDATAFORMAT_SUBTYPE_*` GUIDs an extensible mix format can carry.
/// Fixed values from ksmedia.h.
const SUBTYPE_PCM: GUID =
    GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);

pub(super) const SUBTYPE_IEEE_FLOAT: GUID =
    GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);

/// What one frame of a negotiated stream looks like.
#[derive(Clone, Copy, Debug)]
pub(super) struct StreamFormat {
    pub(super) sample_rate_hz: u32,
    pub(super) channels: usize,
    pub(super) sample: SampleFormat,
}

/// Classify a `WAVEFORMATEX` (possibly a `WAVEFORMATEXTENSIBLE`).
///
/// # Safety
/// `format` must point at a valid `WAVEFORMATEX`, with `cbSize` bytes of
/// extension following it when the tag is `WAVE_FORMAT_EXTENSIBLE`.
pub(super) unsafe fn classify_format(
    format: *const WAVEFORMATEX,
) -> Result<StreamFormat, CaptureError> {
    if format.is_null() {
        return Err(unavailable("the audio engine returned a null mix format"));
    }
    let wf = unsafe { &*format };
    let (tag, bits) = if wf.wFormatTag == WAVE_FORMAT_EXTENSIBLE {
        let ext = unsafe { &*(format as *const WAVEFORMATEXTENSIBLE) };
        let tag = match ext.SubFormat {
            SUBTYPE_IEEE_FLOAT => WAVE_FORMAT_IEEE_FLOAT,
            SUBTYPE_PCM => WAVE_FORMAT_PCM,
            other => {
                return Err(unavailable(format!(
                    "unsupported extensible mix subformat {other:?}"
                )))
            }
        };
        (tag, wf.wBitsPerSample)
    } else {
        (wf.wFormatTag, wf.wBitsPerSample)
    };

    let sample = match (tag, bits) {
        (WAVE_FORMAT_IEEE_FLOAT, 32) => SampleFormat::F32,
        (WAVE_FORMAT_PCM, 16) => SampleFormat::I16,
        (WAVE_FORMAT_PCM, 32) => SampleFormat::I32,
        _ => {
            return Err(unavailable(format!(
                "unsupported mix format: tag={tag} bits={bits}"
            )))
        }
    };
    if wf.nSamplesPerSec == 0 {
        return Err(unavailable(
            "the audio engine reported a zero sample rate",
        ));
    }
    Ok(StreamFormat {
        sample_rate_hz: wf.nSamplesPerSec,
        channels: wf.nChannels.max(1) as usize,
        sample,
    })
}

/// Build a plain `WAVEFORMATEX` for a format we ask the engine to produce.
/// Only used on the process-loopback path, where we choose the format rather
/// than accepting the endpoint's.
pub(super) fn wave_format(
    sample: SampleFormat,
    channels: u16,
    sample_rate_hz: u32,
) -> WAVEFORMATEX {
    let bits = (sample.bytes_per_sample() * 8) as u16;
    let block_align = channels * (bits / 8);
    WAVEFORMATEX {
        wFormatTag: match sample {
            SampleFormat::F32 => WAVE_FORMAT_IEEE_FLOAT,
            SampleFormat::I16 | SampleFormat::I32 => WAVE_FORMAT_PCM,
        },
        nChannels: channels,
        nSamplesPerSec: sample_rate_hz,
        nAvgBytesPerSec: sample_rate_hz * block_align as u32,
        nBlockAlign: block_align,
        wBitsPerSample: bits,
        cbSize: 0,
    }
}

/// Formats to offer the process-loopback engine, best first.
///
/// The engine converts to whatever we ask for, so the first entry is simply
/// what costs us least downstream: mono float at the rate everything else
/// uses. The rest are a ladder for drivers that refuse it — the last is the
/// shape Microsoft's own ApplicationLoopback sample uses, which is the most
/// conservative thing anyone has shipped against this API.
pub(super) const PROCESS_LOOPBACK_FORMATS: [(SampleFormat, u16, u32); 4] = [
    (SampleFormat::F32, 1, 48_000),
    (SampleFormat::F32, 2, 48_000),
    (SampleFormat::I16, 1, 48_000),
    (SampleFormat::I16, 2, 44_100),
];

// ── Process table (names, parents, ownership) ─────────────────────────────
