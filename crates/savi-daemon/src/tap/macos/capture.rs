use super::*;

/// Roughly 2.7 s of backlog at the typical 512-frame IO cadence; the IO
/// thread drops (never blocks) when the consumer stalls past that.
const CHANNEL_CAPACITY: usize = 256;

/// Shared with the HAL's realtime IO thread through `inClientData`.
struct IoCtx {
    tx: SyncSender<Vec<f32>>,
    dropped: AtomicU64,
}

unsafe extern "C" fn io_proc(
    _device: ffi::AudioObjectID,
    _now: *const ffi::AudioTimeStamp,
    input: *const ffi::AudioBufferList,
    _input_time: *const ffi::AudioTimeStamp,
    _output: *mut ffi::AudioBufferList,
    _output_time: *const ffi::AudioTimeStamp,
    client_data: *mut c_void,
) -> ffi::OSStatus {
    if input.is_null() || client_data.is_null() {
        return 0;
    }
    let ctx = &*(client_data as *const IoCtx);
    let n_buffers = (*input).mNumberBuffers as usize;
    if n_buffers == 0 {
        return 0;
    }
    let buffers =
        std::slice::from_raw_parts((*input).mBuffers.as_ptr(), n_buffers);

    // NOTE: this allocates on the realtime audio thread. Tolerable for a
    // capture (not playback) path; swap in a preallocated ring buffer if
    // overloads ever show up.
    let mut mono = Vec::new();
    if n_buffers == 1 {
        let buf = &buffers[0];
        if buf.mData.is_null() {
            return 0;
        }
        let samples = std::slice::from_raw_parts(
            buf.mData as *const f32,
            (buf.mDataByteSize / 4) as usize,
        );
        downmix_interleaved(
            samples,
            buf.mNumberChannels.max(1) as usize,
            &mut mono,
        );
    } else {
        // Non-interleaved: one plane per buffer.
        let mut planes = Vec::with_capacity(n_buffers);
        for buf in buffers {
            if buf.mData.is_null() {
                continue;
            }
            let samples = std::slice::from_raw_parts(
                buf.mData as *const f32,
                (buf.mDataByteSize / 4) as usize,
            );
            let mut plane = Vec::new();
            downmix_interleaved(
                samples,
                buf.mNumberChannels.max(1) as usize,
                &mut plane,
            );
            planes.push(plane);
        }
        downmix_planar(&planes, &mut mono);
    }
    if mono.is_empty() {
        return 0;
    }
    if let Err(TrySendError::Full(_)) = ctx.tx.try_send(mono) {
        ctx.dropped.fetch_add(1, Ordering::Relaxed);
    }
    0
}

struct TapGuard {
    id: ffi::AudioObjectID,
    destroy: ffi::DestroyProcessTapFn,
}

impl Drop for TapGuard {
    fn drop(&mut self) {
        unsafe { (self.destroy)(self.id) };
    }
}

struct AggregateGuard {
    id: ffi::AudioObjectID,
}

impl Drop for AggregateGuard {
    fn drop(&mut self) {
        unsafe { ffi::AudioHardwareDestroyAggregateDevice(self.id) };
    }
}

struct IoProcGuard {
    device: ffi::AudioObjectID,
    proc_id: ffi::AudioDeviceIOProcID,
    started: bool,
}

impl Drop for IoProcGuard {
    fn drop(&mut self) {
        unsafe {
            if self.started {
                ffi::AudioDeviceStop(self.device, self.proc_id);
            }
            // The HAL guarantees the proc is not in flight once this returns,
            // making it safe to free the IoCtx afterwards.
            ffi::AudioDeviceDestroyIOProcID(self.device, self.proc_id);
        }
    }
}

struct Running {
    // Drop order = declaration order: stop IO first, then tear down the
    // aggregate, then the tap; free the callback context only after IO is
    // provably finished with it.
    _io: IoProcGuard,
    _aggregate: AggregateGuard,
    _tap: TapGuard,
    ctx: Box<IoCtx>,
    rx: Receiver<Vec<f32>>,
    sample_rate_hz: u32,
}

/// Everything from a built `CATapDescription` to a running IO proc: create
/// the tap, validate its format, wrap it in a private aggregate device
/// clocked by the default output, and start the IO callback. Consumes
/// (releases) `desc` in all paths. Shared by the global and per-process
/// sources — only the description differs.
fn build_running(desc: *mut c_void) -> Result<Running, CaptureError> {
    let (create_tap, destroy_tap) = ffi::tap_fns().ok_or_else(|| {
        unsafe { ffi::send0_void(desc, ffi::sel(c"release")) };
        unavailable(
            "Core Audio process taps need macOS 14.4+ (symbols not found)",
        )
    })?;

    let mut tap_id = ffi::kAudioObjectUnknown;
    let status = unsafe { create_tap(desc, &mut tap_id) };
    unsafe { ffi::send0_void(desc, ffi::sel(c"release")) };
    if status != 0 || tap_id == ffi::kAudioObjectUnknown {
        return Err(unavailable(format!(
            "AudioHardwareCreateProcessTap failed: {} (system-audio recording \
                 permission denied?)",
            status_desc(status)
        )));
    }
    let tap = TapGuard {
        id: tap_id,
        destroy: destroy_tap,
    };

    let format: ffi::AudioStreamBasicDescription = get_property(
        tap.id,
        ffi::kAudioTapPropertyFormat,
        ffi::AudioStreamBasicDescription::default(),
    )?;
    if format.mFormatID != ffi::kAudioFormatLinearPCM
        || format.mFormatFlags & ffi::kAudioFormatFlagIsFloat == 0
        || format.mBitsPerChannel != 32
    {
        return Err(unavailable(format!(
            "unexpected tap format: id={} flags={:#x} bits={}",
            status_desc(format.mFormatID as i32),
            format.mFormatFlags,
            format.mBitsPerChannel
        )));
    }
    let sample_rate_hz = format.mSampleRate.round() as u32;
    if sample_rate_hz == 0 {
        return Err(unavailable("tap reported a zero sample rate"));
    }
    let tap_uid = get_string_property(tap.id, ffi::kAudioTapPropertyUID)?;

    let output_device: ffi::AudioObjectID = get_property(
        ffi::kAudioObjectSystemObject,
        ffi::kAudioHardwarePropertyDefaultOutputDevice,
        ffi::kAudioObjectUnknown,
    )?;
    if output_device == ffi::kAudioObjectUnknown {
        return Err(unavailable("no default output device"));
    }
    let output_uid =
        get_string_property(output_device, ffi::kAudioDevicePropertyDeviceUID)?;

    let agg_desc = aggregate_description(&tap_uid, &output_uid);
    let mut agg_id = ffi::kAudioObjectUnknown;
    let status = unsafe {
        ffi::AudioHardwareCreateAggregateDevice(
            agg_desc.as_concrete_TypeRef(),
            &mut agg_id,
        )
    };
    if status != 0 || agg_id == ffi::kAudioObjectUnknown {
        return Err(unavailable(format!(
            "AudioHardwareCreateAggregateDevice failed: {}",
            status_desc(status)
        )));
    }
    let aggregate = AggregateGuard { id: agg_id };

    // THE authoritative sample rate is the AGGREGATE's (it is clocked by the
    // default output device), NOT the tap format's. The IOProc delivers
    // buffers at the aggregate's rate; stamping chunks with the tap's nominal
    // rate produced chipmunk audio whenever the two disagreed (tap said
    // 48 kHz, MacBook speakers clock 44.1 kHz → +8.8% speed and pitch).
    let sample_rate_hz = match get_property::<f64>(
        aggregate.id,
        ffi::kAudioDevicePropertyNominalSampleRate,
        0.0,
    ) {
        Ok(rate) if rate > 0.0 => rate.round() as u32,
        // query failed — the tap format is the best guess left
        _ => sample_rate_hz,
    };

    let (tx, rx) = std::sync::mpsc::sync_channel(CHANNEL_CAPACITY);
    let ctx = Box::new(IoCtx {
        tx,
        dropped: AtomicU64::new(0),
    });

    let mut proc_id: ffi::AudioDeviceIOProcID = None;
    let status = unsafe {
        ffi::AudioDeviceCreateIOProcID(
            aggregate.id,
            io_proc,
            &*ctx as *const IoCtx as *mut c_void,
            &mut proc_id,
        )
    };
    if status != 0 || proc_id.is_none() {
        return Err(unavailable(format!(
            "AudioDeviceCreateIOProcID failed: {}",
            status_desc(status)
        )));
    }
    let mut io = IoProcGuard {
        device: aggregate.id,
        proc_id,
        started: false,
    };

    let status = unsafe { ffi::AudioDeviceStart(aggregate.id, proc_id) };
    if status != 0 {
        return Err(unavailable(format!(
            "AudioDeviceStart failed: {}",
            status_desc(status)
        )));
    }
    io.started = true;

    Ok(Running {
        _io: io,
        _aggregate: aggregate,
        _tap: tap,
        ctx,
        rx,
        sample_rate_hz,
    })
}

/// System-audio capture through a Core Audio process tap. macOS 14.4+;
/// `start()` reports `Unavailable` (never panics, never blocks on network)
/// on older systems, missing permission, or no output device.
pub struct CoreAudioTapSource {
    running: Option<Running>,
    chunks: ChunkAssembler,
}

impl CoreAudioTapSource {
    pub fn new() -> Self {
        Self {
            running: None,
            chunks: ChunkAssembler::new(),
        }
    }

    /// IO buffers dropped because the consumer stalled. Diagnostics only.
    pub fn dropped_buffers(&self) -> u64 {
        self.running
            .as_ref()
            .map(|r| r.ctx.dropped.load(Ordering::Relaxed))
            .unwrap_or(0)
    }
}

impl Default for CoreAudioTapSource {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureSource for CoreAudioTapSource {
    fn name(&self) -> &'static str {
        "coreaudio-tap"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        if self.running.is_some() {
            return Ok(());
        }
        self.chunks.clear();
        self.running = Some(build_running(new_global_tap_description()?)?);
        Ok(())
    }

    fn stop(&mut self) {
        self.running = None;
        self.chunks.clear();
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        // Destructured so the queue and the assembler are borrowed disjointly.
        let Self { running, chunks } = self;
        let running = running.as_ref()?;
        // Global mixdown has no per-app attribution; the per-process tap below
        // is what fills `source_app` in.
        chunks.poll(&running.rx, running.sample_rate_hz, None)
    }
}

// ── TapHub integration (single-process taps + enumeration) ────────────────

/// Hub spawner: an (unstarted) tap over exactly one process object.
pub(crate) fn spawn_single_process_tap(
    handle: &crate::tap::hub::ProcessHandle,
) -> Result<Box<dyn CaptureSource>, CaptureError> {
    Ok(Box::new(SingleProcessTap {
        process_id: handle.id,
        bundle_id: handle.bundle_id.clone(),
        running: None,
        chunks: ChunkAssembler::new(),
    }))
}

/// A tap over ONE process object — the hub's split-by-process unit. Same
/// Core Audio plumbing as the mixdown sources ([`build_running`]); the only
/// difference is the one-element process list and per-chunk attribution.
pub(crate) struct SingleProcessTap {
    process_id: ffi::AudioObjectID,
    bundle_id: String,
    running: Option<Running>,
    chunks: ChunkAssembler,
}

impl CaptureSource for SingleProcessTap {
    fn name(&self) -> &'static str {
        "coreaudio-single-process-tap"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        if self.running.is_some() {
            return Ok(());
        }
        self.chunks.clear();
        self.running = Some(build_running(new_process_tap_description(&[
            self.process_id,
        ])?)?);
        Ok(())
    }

    fn stop(&mut self) {
        self.running = None;
        self.chunks.clear();
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        let Self {
            running,
            chunks,
            bundle_id,
            ..
        } = self;
        let running = running.as_ref()?;
        chunks.poll(&running.rx, running.sample_rate_hz, Some(bundle_id))
    }
}
