use super::*;

/// Roughly 2.7 s of backlog at the typical 10 ms packet cadence; the capture
/// thread drops (never blocks) when the consumer stalls past that. Same
/// number, same reasoning, as the macOS tap.
const CHANNEL_CAPACITY: usize = 256;

/// The engine's own buffer, in 100 ns units. 200 ms is Microsoft's sample
/// value and gives the poll loop plenty of slack.
const BUFFER_DURATION_100NS: i64 = 2_000_000;

/// How long `start()` will wait for the capture thread to report a format.
/// Generous: activating a process-loopback interface is asynchronous and the
/// audio engine may be busy starting an endpoint.
pub(super) const START_TIMEOUT: Duration = Duration::from_secs(10);

/// Which stream a capture thread should open.
#[derive(Clone, Copy)]
enum Target {
    /// The whole default render endpoint, mixed — everything audible.
    Endpoint,
    /// One process and its children (Windows 10 20348+).
    Process(u32),
}

/// A live capture: the thread, its queue, and the negotiated rate.
struct Running {
    stop: Arc<AtomicBool>,
    dropped: Arc<AtomicU64>,
    rx: Receiver<Vec<f32>>,
    sample_rate_hz: u32,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            // The loop checks `stop` at least every wait timeout, so this
            // joins promptly; joining rather than detaching is what makes
            // `stop()` mean the audio has actually stopped.
            let _ = thread.join();
        }
    }
}

/// Start a capture thread and block until it reports its format or fails.
fn start_capture(target: Target) -> Result<Running, CaptureError> {
    let (ready_tx, ready_rx) =
        std::sync::mpsc::channel::<Result<u32, CaptureError>>();
    let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<f32>>(CHANNEL_CAPACITY);
    let stop = Arc::new(AtomicBool::new(false));
    let dropped = Arc::new(AtomicU64::new(0));

    let thread_stop = stop.clone();
    let thread_dropped = dropped.clone();
    let thread = std::thread::Builder::new()
        .name("savi-wasapi-capture".into())
        .spawn(move || {
            capture_thread(target, ready_tx, tx, thread_stop, thread_dropped)
        })
        .map_err(|e| {
            unavailable(format!("could not start the capture thread: {e}"))
        })?;

    match ready_rx.recv_timeout(START_TIMEOUT) {
        Ok(Ok(sample_rate_hz)) => Ok(Running {
            stop,
            dropped,
            rx,
            sample_rate_hz,
            thread: Some(thread),
        }),
        Ok(Err(e)) => {
            let _ = thread.join();
            Err(e)
        }
        Err(RecvTimeoutError::Timeout) => {
            stop.store(true, Ordering::SeqCst);
            Err(unavailable("the audio engine did not start within 10s"))
        }
        Err(RecvTimeoutError::Disconnected) => {
            let _ = thread.join();
            Err(unavailable("the capture thread stopped before it started"))
        }
    }
}

/// The capture thread body: build, report, pump, tear down.
fn capture_thread(
    target: Target,
    ready: std::sync::mpsc::Sender<Result<u32, CaptureError>>,
    tx: SyncSender<Vec<f32>>,
    stop: Arc<AtomicBool>,
    dropped: Arc<AtomicU64>,
) {
    ensure_com();
    let built = match target {
        Target::Endpoint => open_endpoint_loopback(),
        Target::Process(pid) => open_process_loopback(pid),
    };
    let stream = match built {
        Ok(stream) => stream,
        Err(e) => {
            let _ = ready.send(Err(e));
            return;
        }
    };
    if ready.send(Ok(stream.format.sample_rate_hz)).is_err() {
        return; // `start()` gave up — nothing wants this audio
    }
    pump(stream, &tx, &stop, &dropped);
}

/// An initialised, started capture stream and everything needed to read it.
struct Stream {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    format: StreamFormat,
    /// Present on the process-loopback path, which is event-driven; `None`
    /// on the endpoint path, which polls.
    event: Option<HANDLE>,
}

impl Drop for Stream {
    fn drop(&mut self) {
        unsafe {
            let _ = self.client.Stop();
            if let Some(event) = self.event.take() {
                let _ = CloseHandle(event);
            }
        }
    }
}

/// Loopback over the whole default render endpoint — everything audible,
/// mixed by the engine. Available on every supported Windows.
fn open_endpoint_loopback() -> Result<Stream, CaptureError> {
    let device = default_render_device()?;
    unsafe {
        let client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| com_err("IMMDevice::Activate(IAudioClient)", e))?;
        let mix = client
            .GetMixFormat()
            .map_err(|e| com_err("GetMixFormat", e))?;
        // Shared mode accepts only the engine's own mix format, so this is
        // read, not chosen.
        let format = classify_format(mix);
        let init = client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            BUFFER_DURATION_100NS,
            0,
            mix,
            None,
        );
        CoTaskMemFree(Some(mix as *const _ as *const std::ffi::c_void));
        let format = format?;
        init.map_err(|e| com_err("IAudioClient::Initialize(loopback)", e))?;
        finish_stream(client, format, None)
    }
}

/// Loopback over ONE process and its children. Windows 10 build 20348+;
/// anything older fails here, which is what keeps ambient capture from
/// pretending to work.
fn open_process_loopback(pid: u32) -> Result<Stream, CaptureError> {
    let client = activate_process_loopback_client(pid)?;
    unsafe {
        // Unlike the endpoint path, the engine converts to whatever we ask
        // for, so walk the ladder until one sticks.
        let mut last: Option<CaptureError> = None;
        for (sample, channels, rate) in PROCESS_LOOPBACK_FORMATS {
            let wf = wave_format(sample, channels, rate);
            match client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK
                    | AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                BUFFER_DURATION_100NS,
                0,
                &wf,
                None,
            ) {
                Ok(()) => {
                    let format = StreamFormat {
                        sample_rate_hz: rate,
                        channels: channels as usize,
                        sample,
                    };
                    let event =
                        CreateEventW(None, false, false, PCWSTR::null())
                            .map_err(|e| com_err("CreateEventW", e))?;
                    client
                        .SetEventHandle(event)
                        .map_err(|e| com_err("SetEventHandle", e))?;
                    return finish_stream(client, format, Some(event));
                }
                Err(e) => {
                    last = Some(com_err(
                        "IAudioClient::Initialize(process loopback)",
                        e,
                    ))
                }
            }
        }
        Err(last
            .unwrap_or_else(|| unavailable("no capture format was accepted")))
    }
}

/// Fetch the capture service and start the clock.
fn finish_stream(
    client: IAudioClient,
    format: StreamFormat,
    event: Option<HANDLE>,
) -> Result<Stream, CaptureError> {
    unsafe {
        let capture: IAudioCaptureClient = client
            .GetService()
            .map_err(|e| com_err("GetService(IAudioCaptureClient)", e))?;
        client
            .Start()
            .map_err(|e| com_err("IAudioClient::Start", e))?;
        Ok(Stream {
            client,
            capture,
            format,
            event,
        })
    }
}

/// How long to sleep between polls when there is no event to wait on, and the
/// cap on how long to wait when there is. Both are short enough that `stop()`
/// is felt immediately.
const POLL_INTERVAL: Duration = Duration::from_millis(10);

const EVENT_WAIT_MS: u32 = 200;

/// Read packets until told to stop.
fn pump(
    stream: Stream,
    tx: &SyncSender<Vec<f32>>,
    stop: &AtomicBool,
    dropped: &AtomicU64,
) {
    let mut scratch: Vec<f32> = Vec::new();
    while !stop.load(Ordering::Relaxed) {
        match stream.event {
            Some(event) => {
                // A timeout is not an error: a process that stops making
                // sound stops signalling, and we still need to see `stop`.
                let _ = unsafe { WaitForSingleObject(event, EVENT_WAIT_MS) };
            }
            None => std::thread::sleep(POLL_INTERVAL),
        }
        loop {
            // Only a yes/no: the packet's real length comes back from
            // GetBuffer, and a zero here means the queue is drained.
            if matches!(
                unsafe { stream.capture.GetNextPacketSize() },
                Ok(0) | Err(_)
            ) {
                break;
            }
            let mut data: *mut u8 = std::ptr::null_mut();
            let mut frames: u32 = 0;
            let mut flags: u32 = 0;
            if unsafe {
                stream.capture.GetBuffer(
                    &mut data,
                    &mut frames,
                    &mut flags,
                    None,
                    None,
                )
            }
            .is_err()
            {
                break;
            }
            if frames > 0 {
                let bytes = frames as usize
                    * stream.format.channels
                    * stream.format.sample.bytes_per_sample();
                scratch.clear();
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0
                    || data.is_null()
                {
                    // The engine may hand back a silence marker with no data
                    // behind it. Emitting the zeros keeps the timeline
                    // honest: a gap in the samples is a gap in the audio.
                    scratch.resize(frames as usize, 0.0);
                } else {
                    let raw =
                        unsafe { std::slice::from_raw_parts(data, bytes) };
                    decode_to_mono(
                        raw,
                        stream.format.sample,
                        stream.format.channels,
                        &mut scratch,
                    );
                }
                if let Err(TrySendError::Full(_)) =
                    tx.try_send(std::mem::take(&mut scratch))
                {
                    dropped.fetch_add(1, Ordering::Relaxed);
                }
            }
            // Always release, even for a zero-frame packet: not releasing
            // wedges the stream.
            let _ = unsafe { stream.capture.ReleaseBuffer(frames) };
        }
    }
}

// ── The two sources ───────────────────────────────────────────────────────

/// System-audio capture through WASAPI loopback over the default render
/// endpoint — the whole mixdown, the Windows counterpart of
/// [`crate::tap::macos::CoreAudioTapSource`].
///
/// `start()` reports `Unavailable` (never panics, never blocks on network)
/// when there is no render endpoint or the engine refuses the stream.
pub struct WasapiLoopbackSource {
    running: Option<Running>,
    chunks: ChunkAssembler,
}

impl WasapiLoopbackSource {
    pub fn new() -> Self {
        Self {
            running: None,
            chunks: ChunkAssembler::new(),
        }
    }

    /// Packets dropped because the consumer stalled. Diagnostics only.
    pub fn dropped_buffers(&self) -> u64 {
        self.running
            .as_ref()
            .map(|r| r.dropped.load(Ordering::Relaxed))
            .unwrap_or(0)
    }
}

impl Default for WasapiLoopbackSource {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureSource for WasapiLoopbackSource {
    fn name(&self) -> &'static str {
        "wasapi-loopback"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        if self.running.is_some() {
            return Ok(());
        }
        self.chunks.clear();
        self.running = Some(start_capture(Target::Endpoint)?);
        Ok(())
    }

    fn stop(&mut self) {
        self.running = None;
        self.chunks.clear();
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        let Self { running, chunks } = self;
        let running = running.as_ref()?;
        // The endpoint mixdown has no per-app attribution; the per-process
        // source below is what fills `source_app` in.
        chunks.poll(&running.rx, running.sample_rate_hz, None)
    }
}

/// Hub spawner: an (unstarted) loopback over exactly one process.
pub(crate) fn spawn_single_process_tap(
    handle: &ProcessHandle,
) -> Result<Box<dyn CaptureSource>, CaptureError> {
    Ok(Box::new(SingleProcessLoopback {
        pid: handle.id,
        bundle_id: handle.bundle_id.clone(),
        running: None,
        chunks: ChunkAssembler::new(),
    }))
}

/// Loopback over ONE process — the hub's split-by-process unit, and the
/// counterpart of macOS's `SingleProcessTap`.
pub(crate) struct SingleProcessLoopback {
    pid: u32,
    bundle_id: String,
    running: Option<Running>,
    chunks: ChunkAssembler,
}

impl CaptureSource for SingleProcessLoopback {
    fn name(&self) -> &'static str {
        "wasapi-process-loopback"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        if self.running.is_some() {
            return Ok(());
        }
        self.chunks.clear();
        self.running = Some(start_capture(Target::Process(self.pid))?);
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
