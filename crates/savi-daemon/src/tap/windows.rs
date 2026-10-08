//! Windows system-audio capture via WASAPI loopback.
//!
//! The Windows half of the [`CaptureSource`] seam, mirroring
//! [`super::macos`] shape for shape so the hub above them can stay ignorant
//! of which OS it runs on:
//!
//! | | macOS | Windows |
//! |---|---|---|
//! | whole system | global `CATapDescription` | render-endpoint loopback |
//! | one process | `initMonoMixdownOfProcesses:` |
//!   `ActivateAudioInterfaceAsync` + `PROCESS_LOOPBACK` |
//! | who is emitting | `kAudioHardwarePropertyProcessObjectList` |
//!   `IAudioSessionManager2` sessions |
//! | is it ours | responsible process | parent-process chain |
//!
//! Availability differs in one way worth knowing. The whole-endpoint loopback
//! is ancient (Vista) and always there; PER-PROCESS loopback arrived in
//! Windows 10 build 20348 (Windows 11), so on an older Windows the hub's
//! per-process spawner fails and ambient capture reports itself unavailable
//! rather than silently recording the wrong thing. That is deliberately the
//! same failure shape as macOS < 14.4, which has no process taps either.
//!
//! Unlike macOS there is no consent prompt: Windows does not gate loopback
//! capture behind anything like TCC. The product promise is unchanged — the
//! samples never leave the process, they feed the local VAD/Whisper pipeline
//! and nothing else.
//!
//! ## Threading
//!
//! Every source owns one capture thread. The thread does ALL the COM work —
//! it initialises the apartment, builds the client, pumps `GetBuffer`, and
//! tears everything down — because COM interface pointers are not `Send` and
//! shipping them across a thread boundary would need marshalling we have no
//! use for. `start()` blocks on a one-shot channel until that thread reports
//! either the negotiated sample rate or the error, so a failure surfaces from
//! `start()` exactly as it does on macOS.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::Arc;
use std::time::Duration;

use windows::core::{implement, Interface, Ref, GUID, HRESULT, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, S_OK};
use windows::Win32::Media::Audio::{
    eConsole, eRender, ActivateAudioInterfaceAsync, AudioSessionStateExpired,
    IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler,
    IActivateAudioInterfaceCompletionHandler_Impl, IAudioCaptureClient,
    IAudioClient, IAudioSessionControl2, IAudioSessionManager2, IMMDevice,
    IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
    AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    AUDCLNT_STREAMFLAGS_LOOPBACK, AUDIOCLIENT_ACTIVATION_PARAMS,
    AUDIOCLIENT_ACTIVATION_PARAMS_0,
    AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
    AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
    VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, BLOB, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
    TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    CreateEventW, GetCurrentProcessId, WaitForSingleObject,
};
use windows::Win32::System::Variant::VT_BLOB;

use super::hub::ProcessHandle;
use super::{
    decode_to_mono, is_self_or_descendant, AudioChunk, CaptureError,
    CaptureSource, ChunkAssembler, ProcessOwner, SampleFormat,
};

fn unavailable(msg: impl Into<String>) -> CaptureError {
    CaptureError::Unavailable(msg.into())
}

/// Render a COM failure with its HRESULT, which is the only thing anyone can
/// look up when one of these lands in a log.
fn com_err(what: &str, e: windows::core::Error) -> CaptureError {
    unavailable(format!(
        "{what} failed: {} ({:#010x})",
        e.message(),
        e.code().0
    ))
}

// ── Format identification ─────────────────────────────────────────────────

/// `WAVE_FORMAT_*` tags we care about. Not in the `windows` crate's audio
/// module (they live in mmreg.h, which it does not project), and small enough
/// that naming them here beats pulling another feature in.
const WAVE_FORMAT_PCM: u16 = 1;
const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;

/// The two `KSDATAFORMAT_SUBTYPE_*` GUIDs an extensible mix format can carry.
/// Fixed values from ksmedia.h.
const SUBTYPE_PCM: GUID =
    GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
const SUBTYPE_IEEE_FLOAT: GUID =
    GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);

/// What one frame of a negotiated stream looks like.
#[derive(Clone, Copy, Debug)]
struct StreamFormat {
    sample_rate_hz: u32,
    channels: usize,
    sample: SampleFormat,
}

/// Classify a `WAVEFORMATEX` (possibly a `WAVEFORMATEXTENSIBLE`).
///
/// # Safety
/// `format` must point at a valid `WAVEFORMATEX`, with `cbSize` bytes of
/// extension following it when the tag is `WAVE_FORMAT_EXTENSIBLE`.
unsafe fn classify_format(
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
fn wave_format(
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
const PROCESS_LOOPBACK_FORMATS: [(SampleFormat, u16, u32); 4] = [
    (SampleFormat::F32, 1, 48_000),
    (SampleFormat::F32, 2, 48_000),
    (SampleFormat::I16, 1, 48_000),
    (SampleFormat::I16, 2, 44_100),
];

// ── Process table (names, parents, ownership) ─────────────────────────────

/// One snapshot of every running process: pid → (executable name, parent).
///
/// Taken in one shot rather than per-process because the hub rescans every
/// few seconds and asks about a dozen pids each time. The executable name
/// comes from the snapshot too, not from `QueryFullProcessImageName`, which
/// needs a handle the OS may refuse for protected processes — and a browser
/// we cannot name is a browser we cannot tap.
struct ProcessTable {
    names: HashMap<u32, String>,
    parents: HashMap<u32, u32>,
}

fn process_table() -> Option<ProcessTable> {
    let mut names = HashMap::new();
    let mut parents = HashMap::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut ok = Process32FirstW(snapshot, &mut entry).is_ok();
        while ok {
            let len = entry
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len])
                .to_ascii_lowercase();
            if !name.is_empty() {
                names.insert(entry.th32ProcessID, name);
            }
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            ok = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    if names.is_empty() {
        return None; // the snapshot failed in a way that left us blind
    }
    Some(ProcessTable { names, parents })
}

impl ProcessTable {
    /// Whose audio a process emits. `Unknown` only when the table cannot place
    /// the pid at all — callers treat that as "might be ours" and skip it.
    fn owner(&self, pid: u32, own_pid: u32) -> ProcessOwner {
        if !self.parents.contains_key(&pid) {
            return ProcessOwner::Unknown;
        }
        if is_self_or_descendant(&self.parents, pid, own_pid) {
            // Our WebView2 host is a child of this process, so its audio —
            // the reviewer's TTS, the re-listen player — lands here.
            ProcessOwner::SelfApp
        } else {
            ProcessOwner::Other
        }
    }
}

// ── Enumeration ───────────────────────────────────────────────────────────

/// COM, per thread, once. `CoInitializeEx` returning `S_FALSE` (already
/// initialised) or `RPC_E_CHANGED_MODE` (someone else picked an apartment) is
/// success as far as we are concerned — we only need SOME apartment, and the
/// Tauri shell's main thread is an STA we must not fight.
fn ensure_com() {
    thread_local! {
        static INIT: std::cell::Cell<bool> =
            const { std::cell::Cell::new(false) };
    }
    INIT.with(|done| {
        if done.get() {
            return;
        }
        done.set(true);
        // The HRESULT is deliberately ignored: every failure mode here means
        // "an apartment already exists", and a genuine failure will surface
        // from the very next COM call with a better message.
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    });
}

fn default_render_device() -> Result<IMMDevice, CaptureError> {
    ensure_com();
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(
                |e| com_err("CoCreateInstance(MMDeviceEnumerator)", e),
            )?;
        enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| com_err("GetDefaultAudioEndpoint(render)", e))
    }
}

/// Every process with a live audio session on the default render endpoint,
/// as hub handles. The Windows counterpart of macOS's process-object list.
///
/// One handle per PROCESS, not per session: a process may hold several
/// sessions (one per stream), and process loopback captures the process
/// whole, so tapping it twice would just double its audio into the mix.
pub(crate) fn enumerate_audio_processes() -> Vec<ProcessHandle> {
    // "Nothing is playing" and "I could not look" are different answers, and
    // every step below used to give the first when it meant the second: four
    // `let ... else { return Vec::new() }` arms, each discarding a COM error.
    // Downstream that becomes a capture which reports itself as recording,
    // announces segments, and leaves every one of their files at zero bytes —
    // a chain that took three dogfood sessions to walk back to here. An empty
    // result is now allowed to say why.
    let device = match default_render_device() {
        Ok(d) => d,
        Err(e) => {
            enum_problem(format_args!("no default render endpoint: {e}"));
            return Vec::new();
        }
    };
    let Some(table) = process_table() else {
        enum_problem(format_args!("could not snapshot the process table"));
        return Vec::new();
    };
    let own_pid = unsafe { GetCurrentProcessId() };

    let mut handles: Vec<ProcessHandle> = Vec::new();
    let mut seen: std::collections::HashSet<u32> =
        std::collections::HashSet::new();
    // Why sessions were passed over, so "0 processes" can be told apart from
    // "8 sessions, all of them skipped for a reason we can name".
    //
    // `total` is declared without a value: every path that reads it below has
    // gone through the assignment, and seeding it with a 0 nobody reads is
    // exactly the dead store the compiler objects to.
    let total;
    let (mut skipped_expired, mut skipped_system, mut skipped_unnamed): (
        u32,
        u32,
        u32,
    ) = (0, 0, 0);
    unsafe {
        let manager =
            match device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) {
                Ok(m) => m,
                Err(e) => {
                    enum_problem(format_args!(
                        "IAudioSessionManager2 unavailable: {e}"
                    ));
                    return Vec::new();
                }
            };
        let sessions = match manager.GetSessionEnumerator() {
            Ok(s) => s,
            Err(e) => {
                enum_problem(format_args!("GetSessionEnumerator failed: {e}"));
                return Vec::new();
            }
        };
        let count = sessions.GetCount().unwrap_or(0);
        total = count;
        for i in 0..count {
            let Ok(control) = sessions.GetSession(i) else {
                continue;
            };
            // An expired session's process is gone; tapping it would fail on
            // every rescan for as long as Windows keeps the record around.
            if matches!(control.GetState(),
                 Ok(state) if state == AudioSessionStateExpired)
            {
                skipped_expired += 1;
                continue;
            }
            let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
                continue;
            };
            // System sounds are the OS's own chirps under pid 0. Not exposure.
            //
            // `== S_OK`, NOT `.is_ok()`. This method answers a QUESTION with an
            // HRESULT: S_OK means "yes, this is the system-sounds session",
            // S_FALSE means "no, it is an ordinary app". Both are success
            // codes, so windows-rs's `HRESULT::is_ok()` (`self.0 >= 0`) is true
            // for either — and the guard therefore skipped EVERY session on the
            // endpoint. Enumeration always came back empty, focus matched no
            // process, and a Windows capture recorded nothing at all while
            // reporting itself as recording. Verified here: with one app
            // playing, the endpoint reported 1 session and this line discarded
            // it as system sounds.
            if control2.IsSystemSoundsSession() == S_OK {
                skipped_system += 1;
                continue;
            }
            let Ok(pid) = control2.GetProcessId() else {
                continue;
            };
            if pid == 0 || !seen.insert(pid) {
                continue;
            }
            let Some(name) = table.names.get(&pid) else {
                skipped_unnamed += 1;
                continue;
            };
            handles.push(ProcessHandle {
                id: pid,
                bundle_id: name.clone(),
                owner: table.owner(pid, own_pid),
            });
        }
    }
    // An empty list is USUALLY just an idle machine, and saying so every rescan
    // is noise: with nothing playing, the endpoint still reports Windows' own
    // system-sounds session, which is correctly skipped. That is the normal
    // shape and it stays silent.
    //
    // Two shapes are NOT normal and keep their line:
    //
    //   * more than one "system-sounds" session, which is a contradiction —
    //     an endpoint has exactly one. Seeing several means the test that
    //     identifies it is matching things it should not, which is precisely
    //     the S_FALSE bug that made every Windows capture record nothing. The
    //     check that found it therefore survives, minus the false alarms.
    //   * a session whose process could not be named, which is a real gap
    //     between the session list and the process table.
    if handles.is_empty() && !is_ordinary_idle(skipped_system, skipped_unnamed)
    {
        enum_problem(format_args!(
            "the endpoint reported {total} audio session(s) and none produced \
             a process \
             ({skipped_expired} expired, {skipped_system} system-sounds, \
              {skipped_unnamed} \
             with no process name)",
        ));
    }
    handles
}

/// Does an empty enumeration look like an ordinary idle machine?
///
/// With nothing playing, the endpoint still reports Windows' own system-sounds
/// session and nothing else, and that is not worth a line every rescan. The two
/// exceptions are what keep this useful rather than merely quiet: an endpoint
/// has exactly ONE system-sounds session, so several means whatever identifies
/// it is over-matching (the S_FALSE bug, which reported every session as system
/// sounds and cost three dogfood runs), and a session whose process cannot be
/// named is a real gap between the session list and the process table.
fn is_ordinary_idle(skipped_system: u32, skipped_unnamed: u32) -> bool {
    skipped_unnamed == 0 && skipped_system <= 1
}

/// Say why the enumeration came back empty — throttled, because the hub
/// rescans every few seconds and a genuinely idle machine is not news.
fn enum_problem(what: std::fmt::Arguments<'_>) {
    use std::sync::atomic::{AtomicU64, Ordering};
    /// Long enough that a quiet machine does not fill the log, short enough
    /// that the line is present in whatever window a person is watching.
    const EVERY: u64 = 30_000;
    static LAST_MS: AtomicU64 = AtomicU64::new(0);
    let now = savi_core::event::now_ms().max(0) as u64;
    let last = LAST_MS.load(Ordering::Relaxed);
    if last != 0 && now.saturating_sub(last) < EVERY {
        return;
    }
    LAST_MS.store(now, Ordering::Relaxed);
    eprintln!("savi: audio process enumeration found nothing — {what}");
}

// ── Capture ───────────────────────────────────────────────────────────────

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
const START_TIMEOUT: Duration = Duration::from_secs(10);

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

/// Drive `ActivateAudioInterfaceAsync` to a finished `IAudioClient`.
///
/// The call is asynchronous by contract even though it completes in
/// milliseconds, so this hands it a completion handler and waits on a
/// channel. Both `params` and `prop` stay alive until the result is read —
/// the blob is borrowed, not copied.
fn activate_process_loopback_client(
    pid: u32,
) -> Result<IAudioClient, CaptureError> {
    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                // The audio-emitting process is often a child (Chromium's
                // audio utility); including the tree is what makes tapping
                // "this process" mean what a user would expect.
                ProcessLoopbackMode:
                    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };

    // ManuallyDrop, and it is load-bearing.
    //
    // PROPVARIANT owns what it points at: its Drop calls PropVariantClear,
    // which for VT_BLOB hands pBlobData to CoTaskMemFree. pBlobData here is
    // `params` — a STACK local we are lending to the activation call, not
    // something the COM allocator ever handed out. Letting this drop normally
    // frees a stack address, corrupts the heap, and Windows kills the process
    // with STATUS_STACK_BUFFER_OVERRUN (0xC0000409) — no panic, no message,
    // just a dead daemon shortly after the first tap is spawned.
    //
    // The struct itself owns no heap memory, so forgoing the clear leaks
    // nothing. `params` outlives the call because the activation is awaited
    // below before this function returns.
    //
    // This went unseen for as long as it did because enumeration returned an
    // empty list (the S_FALSE bug), so no tap was ever spawned and this
    // function was never called.
    let mut prop = std::mem::ManuallyDrop::new(PROPVARIANT::default());
    unsafe {
        let inner = &mut prop.Anonymous.Anonymous;
        inner.vt = VT_BLOB;
        inner.Anonymous.blob = BLOB {
            cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
            pBlobData: &mut params as *mut _ as *mut u8,
        };
    }

    let (done_tx, done_rx) = std::sync::mpsc::sync_channel::<()>(1);
    let handler: IActivateAudioInterfaceCompletionHandler =
        ActivateHandler { done: done_tx }.into();

    let operation = unsafe {
        ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*prop),
            &handler,
        )
    }
    .map_err(|e| {
        com_err(
            "ActivateAudioInterfaceAsync (per-process loopback needs Windows \
             10 \
                 build 20348+)",
            e,
        )
    })?;

    done_rx.recv_timeout(START_TIMEOUT).map_err(|_| {
        unavailable(
            "the audio engine never finished activating the process tap",
        )
    })?;

    let mut result = HRESULT(0);
    let mut activated: Option<windows::core::IUnknown> = None;
    unsafe { operation.GetActivateResult(&mut result, &mut activated) }
        .map_err(|e| com_err("GetActivateResult", e))?;
    result
        .ok()
        .map_err(|e| com_err("process-loopback activation", e))?;
    activated
        .ok_or_else(|| {
            unavailable("process-loopback activation returned no interface")
        })?
        .cast::<IAudioClient>()
        .map_err(|e| com_err("QueryInterface(IAudioClient)", e))
}

/// Signals a channel when `ActivateAudioInterfaceAsync` completes. The
/// callback arrives on an engine thread, which is why this is a channel and
/// not a flag we spin on.
#[implement(IActivateAudioInterfaceCompletionHandler)]
struct ActivateHandler {
    done: SyncSender<()>,
}

impl IActivateAudioInterfaceCompletionHandler_Impl for ActivateHandler_Impl {
    fn ActivateCompleted(
        &self,
        _operation: Ref<'_, IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        // The result itself is read by the waiter through the operation it
        // already holds; this only says "you may look now".
        let _ = self.done.send(());
        Ok(())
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
/// [`super::macos::CoreAudioTapSource`].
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_are_send() {
        fn assert_send<T: Send>() {}
        assert_send::<WasapiLoopbackSource>();
        assert_send::<SingleProcessLoopback>();
    }

    #[test]
    fn lifecycle_without_start_yields_nothing() {
        let mut src = WasapiLoopbackSource::new();
        assert_eq!(src.name(), "wasapi-loopback");
        assert!(src.poll_chunk().is_none());
        assert_eq!(src.dropped_buffers(), 0);
        src.stop(); // idempotent, no-op when never started
        assert!(src.poll_chunk().is_none());
    }

    #[test]
    fn single_process_lifecycle_without_start_yields_nothing() {
        let handle = ProcessHandle {
            id: 999_999,
            bundle_id: "chrome.exe".into(),
            owner: ProcessOwner::Other,
        };
        let mut src = spawn_single_process_tap(&handle).unwrap();
        assert_eq!(src.name(), "wasapi-process-loopback");
        assert!(src.poll_chunk().is_none());
        src.stop();
        assert!(src.poll_chunk().is_none());
    }

    /// `WAVEFORMATEX` is `repr(packed)`, so every field has to be copied to a
    /// local before it can be compared — a reference into it is unaligned.
    #[test]
    fn wave_format_is_self_consistent() {
        let wf = wave_format(SampleFormat::F32, 2, 48_000);
        let (tag, bits, block, avg) = (
            wf.wFormatTag,
            wf.wBitsPerSample,
            wf.nBlockAlign,
            wf.nAvgBytesPerSec,
        );
        assert_eq!(tag, WAVE_FORMAT_IEEE_FLOAT);
        assert_eq!(bits, 32);
        assert_eq!(block, 8, "2 channels × 4 bytes");
        assert_eq!(avg, 48_000 * 8);

        let wf = wave_format(SampleFormat::I16, 1, 44_100);
        let (tag, block, avg) =
            (wf.wFormatTag, wf.nBlockAlign, wf.nAvgBytesPerSec);
        assert_eq!(tag, WAVE_FORMAT_PCM);
        assert_eq!(block, 2);
        assert_eq!(avg, 44_100 * 2);
    }

    #[test]
    fn classify_reads_a_plain_float_format() {
        let wf = wave_format(SampleFormat::F32, 2, 48_000);
        let got = unsafe { classify_format(&wf) }.unwrap();
        assert_eq!(got.sample, SampleFormat::F32);
        assert_eq!(got.channels, 2);
        assert_eq!(got.sample_rate_hz, 48_000);
    }

    #[test]
    fn classify_reads_an_extensible_float_format() {
        // What a real endpoint reports: EXTENSIBLE with a float subformat.
        let mut format = wave_format(SampleFormat::F32, 2, 48_000);
        format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
        format.cbSize = 22;
        let ext = WAVEFORMATEXTENSIBLE {
            Format: format,
            SubFormat: SUBTYPE_IEEE_FLOAT,
            ..Default::default()
        };
        let got =
            unsafe { classify_format(&ext as *const _ as *const WAVEFORMATEX) }
                .unwrap();
        assert_eq!(got.sample, SampleFormat::F32);
        assert_eq!(got.channels, 2);
    }

    #[test]
    fn classify_rejects_what_it_cannot_decode() {
        let mut wf = wave_format(SampleFormat::I16, 2, 48_000);
        wf.wBitsPerSample = 24; // packed 24-bit: real, and not supported here
        assert!(unsafe { classify_format(&wf) }.is_err());

        let mut zero = wave_format(SampleFormat::F32, 2, 48_000);
        zero.nSamplesPerSec = 0;
        assert!(unsafe { classify_format(&zero) }.is_err());

        assert!(unsafe { classify_format(std::ptr::null()) }.is_err());
    }

    #[test]
    fn every_offered_process_format_is_one_we_can_decode() {
        // The ladder and the decoder must agree, or a fallback that the
        // engine accepts would produce garbage samples.
        for (sample, channels, rate) in PROCESS_LOOPBACK_FORMATS {
            let wf = wave_format(sample, channels, rate);
            let got = unsafe { classify_format(&wf) }.expect("classifiable");
            assert_eq!(got.sample, sample);
            assert_eq!(got.channels, channels as usize);
            assert_eq!(got.sample_rate_hz, rate);
        }
    }

    #[test]
    fn ownership_reads_the_parent_chain() {
        let table = ProcessTable {
            names: HashMap::from([
                (100, "savi.exe".to_string()),
                (200, "msedgewebview2.exe".to_string()),
                (300, "chrome.exe".to_string()),
            ]),
            parents: HashMap::from([(100, 1), (200, 100), (300, 1)]),
        };
        assert_eq!(
            table.owner(100, 100),
            ProcessOwner::SelfApp,
            "the app itself"
        );
        assert_eq!(
            table.owner(200, 100),
            ProcessOwner::SelfApp,
            "our WebView2 host — the reviewer's TTS comes out of here"
        );
        assert_eq!(
            table.owner(300, 100),
            ProcessOwner::Other,
            "someone's browser"
        );
        assert_eq!(
            table.owner(404, 100),
            ProcessOwner::Unknown,
            "a pid the snapshot never saw is not assumed to be a stranger"
        );
    }

    /// Live end-to-end check: needs an output device. Run manually:
    /// `cargo test -p savi-daemon live_loopback -- --ignored --nocapture`
    #[test]
    #[ignore = "needs a live audio endpoint; run manually"]
    fn live_loopback_captures_chunks() {
        let mut src = WasapiLoopbackSource::new();
        src.start().expect("start wasapi loopback");
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut total_samples = 0usize;
        let mut rate = 0u32;
        while std::time::Instant::now() < deadline {
            if let Some(chunk) = src.poll_chunk() {
                total_samples += chunk.samples.len();
                rate = chunk.sample_rate_hz;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        src.stop();
        println!("captured {total_samples} samples at {rate} Hz");
        assert!(
            total_samples > 0,
            "no audio captured — WASAPI loopback delivers nothing while the \
             system is silent, so play something and re-run"
        );
    }

    /// The empty-enumeration line has to stay quiet about an idle machine
    /// without going quiet about the failure it was written to catch.
    #[test]
    fn an_idle_endpoint_is_silent_but_an_impossible_one_is_not() {
        // Nothing playing: the endpoint still reports Windows' own
        // system-sounds session, every rescan, forever. Not news.
        assert!(
            is_ordinary_idle(1, 0),
            "one system-sounds session is the idle shape"
        );
        assert!(is_ordinary_idle(0, 0), "and so is none at all");

        // An endpoint has exactly ONE system-sounds session, so several means
        // whatever identifies it is over-matching — which is precisely what
        // `.is_ok()` on IsSystemSoundsSession did, reporting every session as
        // system sounds and leaving Windows capture recording nothing.
        assert!(
            !is_ordinary_idle(2, 0),
            "two is impossible and must be said out loud"
        );
        assert!(!is_ordinary_idle(9, 0), "as is nine");

        // A session the process table cannot name is a real gap, at any count.
        assert!(!is_ordinary_idle(1, 1));
        assert!(!is_ordinary_idle(0, 1));
    }

    /// The trap that made Windows capture record nothing at all.
    ///
    /// `IsSystemSoundsSession` answers a QUESTION with an HRESULT — S_OK for
    /// yes, S_FALSE for no — and both are success codes. So `.is_ok()`, which
    /// is `self.0 >= 0`, is true for either answer, and a guard written that
    /// way skips every session on the endpoint rather than just the OS's own.
    /// Enumeration then returns empty forever: focus matches no process, the
    /// capture reports itself recording, and every segment file stays at zero
    /// bytes. Any windows-rs method whose docs say "returns S_FALSE" has to be
    /// compared by VALUE; this pins the reason.
    #[test]
    fn s_false_is_a_success_code_so_is_ok_cannot_answer_a_question() {
        // Imported HERE, not at the top: the fix compares against S_OK, and a
        // module-level S_FALSE would be dead weight in every non-test build.
        use windows::Win32::Foundation::S_FALSE;
        assert!(S_OK.is_ok(), "yes");
        assert!(
            S_FALSE.is_ok(),
            "no — and STILL is_ok(), which is the whole trap"
        );
        assert_ne!(
            S_OK, S_FALSE,
            "so the two answers can only be told apart by value"
        );
    }

    /// Diagnostic, not an assertion: what the session enumerator sees and who
    /// it thinks owns each process. The Windows twin of macOS's
    /// `dump_audio_process_attribution`.
    ///
    /// `cargo test -p savi-daemon dump_audio_process_attribution -- --ignored
    /// --nocapture`
    #[test]
    #[ignore = "diagnostic: prints live audio processes"]
    fn dump_audio_process_attribution() {
        println!("own pid: {}", unsafe { GetCurrentProcessId() });
        for h in enumerate_audio_processes() {
            println!("{:<30} pid={:<8} owner={:?}", h.bundle_id, h.id, h.owner);
        }
    }

    /// Live per-process check: needs a browser playing audio AND Windows 10
    /// build 20348+.
    /// `cargo test -p savi-daemon live_hub -- --ignored --nocapture`
    #[test]
    #[ignore = "needs a browser playing audio + Windows 10 20348+; \
                run manually"]
    fn live_hub_focus_captures_browser_chunks() {
        let hub = super::super::hub::TapHub::system();
        let focus = hub
            .focus(crate::tap::browser_prefixes(None))
            .expect("focus");
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let mut total_samples = 0usize;
        while std::time::Instant::now() < deadline {
            if let Some(chunk) = focus.try_chunk() {
                total_samples += chunk.samples.len();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        drop(focus);
        hub.shutdown();
        println!("captured {total_samples} samples");
        assert!(
            total_samples > 0,
            "no browser audio captured — is a browser playing?"
        );
    }

    /// Live ambient check: ANY process playing audio, not just a browser.
    ///
    /// This is the path that actually spawns a per-process loopback client, so
    /// it is the one that exercises `activate_process_loopback_client` — the
    /// function whose PROPVARIANT once handed a STACK pointer to
    /// PropVariantClear and took the whole daemon down with
    /// STATUS_STACK_BUFFER_OVERRUN. Browser-focused capture reaches it too, but
    /// only when a browser happens to be playing; ambient reaches it with
    /// anything at all, which is what makes it testable here.
    ///
    /// `cargo test -p savi-daemon live_ambient -- --ignored --nocapture` with
    /// any audio playing (`ffplay -f lavfi -i sine=frequency=440 -nodisp`).
    #[test]
    #[ignore = "needs any process playing audio + Windows 10 20348+; run \
         manually"]
    fn live_ambient_taps_any_playing_process() {
        let hub = super::super::hub::TapHub::system();
        let rx = hub.start_ambient();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let (mut samples, mut from) =
            (0usize, std::collections::BTreeSet::new());
        while std::time::Instant::now() < deadline {
            if let Ok(super::super::hub::AmbientEvent::Chunk(tagged)) =
                rx.recv_timeout(Duration::from_millis(200))
            {
                samples += tagged.chunk.samples.len();
                from.insert(tagged.bundle_id);
            }
        }
        hub.shutdown();
        println!("captured {samples} samples from {from:?}");
        assert!(
            samples > 0,
            "no audio captured at all — is anything playing?"
        );
    }
}
