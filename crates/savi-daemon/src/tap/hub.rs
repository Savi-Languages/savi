//! TapHub: the single owner of system-audio taps (SV-18 ambient extension).
//!
//! The hub maintains ONE single-process tap per audio-emitting process and
//! routes tagged chunks to exactly one consumer at a time:
//!
//! - **Ambient** (default from daemon start): every emitting process is
//!   tapped; chunks flow to the ambient engine as [`AmbientEvent`]s.
//! - **Focused** (while a capture session records): non-matching taps are
//!   torn down, only the browser family runs, and chunks feed the capture
//!   `AudioEngine` through [`HubCaptureSource`] — which implements the
//!   existing `CaptureSource` trait, so the engine is untouched.
//!
//! `focus()` attaches synchronously in the caller's (i.e. the
//! `capture/start` request's) path — zero start delay. The periodic rescan
//! only repairs drift: Chromium's audio helper born on first sound, helper
//! respawn, apps starting/stopping playback.
//!
//! Consumers never build taps; tests inject a fake spawner/enumerator, so
//! hub logic runs on any OS.

mod processes;
mod routing;
mod source;

pub use source::HubCaptureSource;

use std::collections::HashMap;

use std::sync::mpsc::{Receiver, SyncSender, TrySendError};

use std::sync::{Arc, Mutex};

use std::time::{Duration, Instant};

use super::{
    matches_browser_bundle, AudioChunk, CaptureError, CaptureSource,
    ProcessOwner,
};

/// One process the OS says exists as an audio client.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct ProcessHandle {
    pub id: u32,
    pub bundle_id: String,
    /// Whose process this is — see [`ProcessOwner`]. Resolved at enumeration
    /// because it is a property of the process, not of the audio.
    pub owner: ProcessOwner,
}

/// Builds an (unstarted) tap for one process. The hub starts it.
pub type TapSpawner = Box<
    dyn Fn(&ProcessHandle) -> Result<Box<dyn CaptureSource>, CaptureError>
        + Send
        + Sync,
>;

/// Lists the processes currently registered as audio clients.
pub type ProcessEnumerator = Box<dyn Fn() -> Vec<ProcessHandle> + Send + Sync>;

pub struct TaggedChunk {
    pub bundle_id: String,
    pub owner: ProcessOwner,
    pub chunk: AudioChunk,
}

/// What the ambient consumer receives. `Paused`/`Resumed` bracket a capture
/// focus so the engine can discard partial VAD windows — ambient audio never
/// carries across a session.
pub enum AmbientEvent {
    Chunk(TaggedChunk),
    Paused,
    Resumed,
}

const CHANNEL_CAP: usize = 256;

const DEFAULT_POLL: Duration = Duration::from_millis(20);

const DEFAULT_RESCAN: Duration = Duration::from_secs(3);

/// How much audio the deepest focused queue may hold before empty laggard
/// queues are treated as silent — bounds the stall a dead tap can cause.
const FOCUS_LAGGARD_MS: u64 = 500;

enum Mode {
    Ambient,
    Focused { prefixes: &'static [&'static str] },
}

struct LiveTap {
    handle: ProcessHandle,
    source: Box<dyn CaptureSource>,
}

struct HubInner {
    mode: Mode,
    taps: HashMap<u32, LiveTap>,
    ambient_enabled: bool,
    ambient_tx: Option<SyncSender<AmbientEvent>>,
    /// Paused/Resumed events awaiting delivery. Chunks are droppable when the
    /// consumer lags; control events are NOT — the poll thread flushes this
    /// queue before routing any ambient chunk, so ordering holds even when
    /// the chunk channel was full at focus/unfocus time.
    ambient_ctrl: std::collections::VecDeque<AmbientEvent>,
    focus_tx: Option<SyncSender<AudioChunk>>,
    /// Per-tap sample queues for the focused MIX (keyed by process id).
    ///
    /// Focused mode can legitimately hold several taps at once — two Chrome
    /// instances are two audio-service processes in the same bundle family,
    /// and a Chrome that played anything earlier keeps delivering zero
    /// buffers all day. Forwarding each tap's chunks into one channel
    /// CONCATENATES the streams: ~100 ms of movie, ~100 ms of the other
    /// tap's silence, repeating — the comb that shredded a real capture.
    /// So the focused route sums the family sample-wise (what a mixer does):
    /// silence contributes zeros, simultaneous audio genuinely mixes.
    focus_pending: HashMap<u32, std::collections::VecDeque<f32>>,
    /// Sample rate of the focused mix — first-seen wins; every family tap
    /// hears the same output device, so rates agree in practice.
    focus_rate: Option<u32>,
    rescan_now: bool,
    thread_started: bool,
    stopped: bool,
    /// Whether "focus matched nothing" has already been said for this focus.
    /// Rescans run every few seconds; the fact is worth saying once, not on a
    /// loop — and worth saying AGAIN if a later focus is equally empty.
    focus_empty_said: bool,
}

pub struct TapHub {
    inner: Mutex<HubInner>,
    spawner: TapSpawner,
    enumerator: ProcessEnumerator,
    poll: Duration,
    rescan: Duration,
}

impl TapHub {
    pub fn new(
        spawner: TapSpawner,
        enumerator: ProcessEnumerator,
    ) -> Arc<Self> {
        Self::new_with_intervals(
            spawner,
            enumerator,
            DEFAULT_POLL,
            DEFAULT_RESCAN,
        )
    }

    pub fn new_with_intervals(
        spawner: TapSpawner,
        enumerator: ProcessEnumerator,
        poll: Duration,
        rescan: Duration,
    ) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(HubInner {
                mode: Mode::Ambient,
                taps: HashMap::new(),
                ambient_enabled: true,
                ambient_tx: None,
                ambient_ctrl: std::collections::VecDeque::new(),
                focus_tx: None,
                focus_pending: HashMap::new(),
                focus_rate: None,
                rescan_now: false,
                thread_started: false,
                stopped: false,
                focus_empty_said: false,
            }),
            spawner,
            enumerator,
            poll,
            rescan,
        })
    }

    /// The real system hub: Core Audio process taps on macOS, WASAPI
    /// per-process loopback on Windows, inert (empty enumerator — no taps
    /// ever) elsewhere.
    pub fn system() -> Arc<Self> {
        #[cfg(target_os = "macos")]
        {
            Self::new(
                Box::new(|handle| {
                    super::macos::spawn_single_process_tap(handle)
                }),
                Box::new(super::macos::enumerate_audio_processes),
            )
        }
        #[cfg(target_os = "windows")]
        {
            Self::new(
                Box::new(|handle| {
                    super::windows::spawn_single_process_tap(handle)
                }),
                Box::new(super::windows::enumerate_audio_processes),
            )
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Self::new(
                Box::new(|_| {
                    Err(CaptureError::Unavailable("no tap on this OS".into()))
                }),
                Box::new(Vec::new),
            )
        }
    }

    /// Only the background listener follows this switch. An explicit
    /// capture keeps its focus until its own handle is released.
    pub fn set_ambient_enabled(&self, enabled: bool) {
        let mut inner = self.inner.lock().unwrap();
        if inner.ambient_enabled == enabled {
            return;
        }
        inner.ambient_enabled = enabled;
        if matches!(inner.mode, Mode::Ambient) {
            let event = if enabled {
                AmbientEvent::Resumed
            } else {
                for tap in inner.taps.values_mut() {
                    tap.source.stop();
                }
                inner.taps.clear();
                AmbientEvent::Paused
            };
            inner.ambient_ctrl.push_back(event);
            inner.rescan_now = true;
        }
    }

    pub fn ambient_enabled(&self) -> bool {
        self.inner.lock().unwrap().ambient_enabled
    }

    /// Enter Ambient mode and return the event stream. Idempotent-ish: a new
    /// call replaces the previous receiver. Spawns the poll thread on first
    /// use; taps attach on its first rescan (immediate).
    pub fn start_ambient(self: &Arc<Self>) -> Receiver<AmbientEvent> {
        let (tx, rx) = std::sync::mpsc::sync_channel(CHANNEL_CAP);
        {
            let mut inner = self.inner.lock().unwrap();
            inner.ambient_tx = Some(tx);
            inner.rescan_now = true;
        }
        self.ensure_thread();
        rx
    }

    /// Switch to Focused mode over `prefixes`, SYNCHRONOUSLY tearing down
    /// non-matching taps and attaching matching ones before returning — this
    /// runs inside the capture/start request path. An empty match is Ok (the
    /// rescan attaches when the browser starts emitting); a spawner failure
    /// (permission denied, tap API missing) is an error the route reports as
    /// `audio: unavailable`. Dropping the returned handle unfocuses.
    pub fn focus(
        self: &Arc<Self>,
        prefixes: &'static [&'static str],
    ) -> Result<FocusHandle, CaptureError> {
        let (tx, rx) = std::sync::mpsc::sync_channel(CHANNEL_CAP);
        {
            let mut inner = self.inner.lock().unwrap();
            inner.mode = Mode::Focused { prefixes };
            inner.focus_tx = Some(tx);
            inner.focus_pending.clear();
            inner.focus_rate = None;
            inner.ambient_ctrl.push_back(AmbientEvent::Paused);
            // Tear down non-matching taps NOW (their audio must not leak into
            // the focused stream), then attach matching processes.
            inner.taps.retain(|_, tap| {
                let keep =
                    matches_browser_bundle(&tap.handle.bundle_id, prefixes);
                if !keep {
                    tap.source.stop();
                }
                keep
            });
            let wanted: Vec<ProcessHandle> = (self.enumerator)()
                .into_iter()
                .filter(|h| matches_browser_bundle(&h.bundle_id, prefixes))
                .collect();
            for handle in wanted {
                if inner.taps.contains_key(&handle.id) {
                    continue;
                }
                let mut source = (self.spawner)(&handle)?;
                source.start()?;
                inner.taps.insert(handle.id, LiveTap { handle, source });
            }
        }
        self.ensure_thread();
        Ok(FocusHandle {
            hub: self.clone(),
            rx,
        })
    }

    /// Recreate the focused browser taps even when the OS process ids have not
    /// changed. Rescanning alone retains an attached tap that delivers zeros.
    /// Keep the focus receiver alive; never briefly enable ambient capture.
    fn recover_focus(&self) -> Result<bool, CaptureError> {
        let mut inner = self.inner.lock().unwrap();
        if !matches!(inner.mode, Mode::Focused { .. }) || inner.stopped {
            return Ok(false);
        }
        for tap in inner.taps.values_mut() {
            tap.source.stop();
        }
        inner.taps.clear();
        inner.focus_pending.clear();
        inner.focus_rate = None;
        self.rescan_taps(&mut inner);
        if inner.taps.is_empty() {
            return Err(CaptureError::Unavailable(
                "no browser audio connection could be restored".into(),
            ));
        }
        Ok(true)
    }

    fn unfocus(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.mode = Mode::Ambient;
        inner.focus_tx = None;
        inner.focus_pending.clear();
        inner.focus_rate = None;
        inner.rescan_now = true; // re-attach every emitter promptly
        if inner.ambient_enabled {
            inner.ambient_ctrl.push_back(AmbientEvent::Resumed);
        } else {
            self.rescan_taps(&mut inner);
        }
    }

    /// Whether a capture focus currently owns the taps (integration tests).
    pub fn is_focused(&self) -> bool {
        matches!(self.inner.lock().unwrap().mode, Mode::Focused { .. })
    }

    /// Bundle ids currently tapped, for `AudioChunk::source_app`-style
    /// reporting.
    pub fn tapped_bundles(&self) -> Vec<String> {
        let inner = self.inner.lock().unwrap();
        let mut bundles: Vec<String> = inner
            .taps
            .values()
            .map(|t| t.handle.bundle_id.clone())
            .collect();
        bundles.sort();
        bundles
    }

    /// Stop everything (test teardown / daemon shutdown).
    pub fn shutdown(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.stopped = true;
        for tap in inner.taps.values_mut() {
            tap.source.stop();
        }
        inner.taps.clear();
    }

    fn ensure_thread(self: &Arc<Self>) {
        let mut inner = self.inner.lock().unwrap();
        if inner.thread_started || inner.stopped {
            return;
        }
        inner.thread_started = true;
        drop(inner);
        let hub = self.clone();
        let _ = std::thread::Builder::new()
            .name("savi-tap-hub".into())
            .spawn(move || hub.run());
    }

    fn run(self: Arc<Self>) {
        // rescan immediately
        let mut last_rescan = Instant::now() - self.rescan;
        loop {
            let mut got_audio = false;
            {
                let mut inner = self.inner.lock().unwrap();
                if inner.stopped {
                    return;
                }
                if inner.rescan_now || last_rescan.elapsed() >= self.rescan {
                    inner.rescan_now = false;
                    last_rescan = Instant::now();
                    self.rescan_taps(&mut inner);
                }
                got_audio |= Self::route_chunks(&mut inner);
            }
            if !got_audio {
                std::thread::sleep(self.poll);
            }
        }
    }
}

/// RAII focus: dropping it returns the hub to Ambient mode.
pub struct FocusHandle {
    hub: Arc<TapHub>,
    rx: Receiver<AudioChunk>,
}

impl FocusHandle {
    pub fn try_chunk(&self) -> Option<AudioChunk> {
        self.rx.try_recv().ok()
    }
}

impl Drop for FocusHandle {
    fn drop(&mut self) {
        self.hub.unfocus();
    }
}

#[cfg(test)]
mod tests;
