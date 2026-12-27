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

    /// Diff the wanted process set (mode-filtered) against live taps.
    fn rescan_taps(&self, inner: &mut HubInner) {
        let wanted: Vec<ProcessHandle> = match inner.mode {
            Mode::Ambient if !inner.ambient_enabled => Vec::new(),
            Mode::Ambient => (self.enumerator)(),
            Mode::Focused { prefixes } => {
                let all = (self.enumerator)();
                let matched: Vec<ProcessHandle> = all
                    .iter()
                    .filter(|h| matches_browser_bundle(&h.bundle_id, prefixes))
                    .cloned()
                    .collect();
                // Matching NOTHING is the quietest possible failure and the
                // most expensive: the capture reports itself as recording, the
                // extension shows "capturing", segments are announced, and
                // every one of their files stays zero bytes — which surfaces
                // much later as ffmpeg calling them corrupt. Say it here, where
                // the answer is, and say what was compared so the two ways it
                // can happen are told apart: nothing browser-like was
                // enumerated at all, or something was and the names did not
                // match.
                if matched.is_empty() && !inner.focus_empty_said {
                    inner.focus_empty_said = true;
                    let seen: Vec<&str> =
                        all.iter().map(|h| h.bundle_id.as_str()).collect();
                    eprintln!(
                        "savi: capture tap matched NO process — nothing will \
                         be recorded.\n  \
                         looked for: {prefixes:?}\n  \
                         audio processes seen: {}",
                        if seen.is_empty() {
                            "(none)".to_string()
                        } else {
                            seen.join(", ")
                        },
                    );
                }
                if !matched.is_empty() {
                    inner.focus_empty_said = false;
                }
                matched
            }
        };
        let wanted_ids: std::collections::HashSet<u32> =
            wanted.iter().map(|h| h.id).collect();
        inner.taps.retain(|id, tap| {
            let keep = wanted_ids.contains(id);
            if !keep {
                tap.source.stop();
            }
            keep
        });
        for handle in wanted {
            if inner.taps.contains_key(&handle.id) {
                continue;
            }
            match (self.spawner)(&handle)
                .and_then(|mut s| s.start().map(|()| s))
            {
                Ok(source) => {
                    inner.taps.insert(handle.id, LiveTap { handle, source });
                }
                Err(e) => eprintln!(
                    "savi: tap spawn failed for {}: {e}",
                    handle.bundle_id
                ),
            }
        }
    }

    /// Drain every live tap once, routing by mode. Bounded per tap so a busy
    /// source can't starve the loop. Control events flush before any ambient
    /// chunk (and gate them) so Paused/Resumed ordering is never violated.
    fn route_chunks(inner: &mut HubInner) -> bool {
        let mut drop_ambient = false;

        while let Some(event) = inner.ambient_ctrl.pop_front() {
            match &inner.ambient_tx {
                Some(tx) => match tx.try_send(event) {
                    Ok(()) => {}
                    Err(TrySendError::Full(event)) => {
                        inner.ambient_ctrl.push_front(event);
                        // consumer lagging — retry next tick, gate chunks
                        break;
                    }
                    Err(TrySendError::Disconnected(_)) => {
                        drop_ambient = true;
                        break;
                    }
                },
                None => break, // no consumer yet — deliver when one attaches
            }
        }
        let ambient_gated = !inner.ambient_ctrl.is_empty();

        let mut got = false;
        let focused = matches!(inner.mode, Mode::Focused { .. });
        for tap in inner.taps.values_mut() {
            for _ in 0..64 {
                let Some(chunk) = tap.source.poll_chunk() else {
                    break;
                };
                got = true;
                if focused {
                    // Queue for the MIX below — see `focus_pending`. Never
                    // forward a single tap's chunk directly: with two family
                    // taps live (two Chrome instances), direct forwarding
                    // interleaves one tap's silence into the other's audio.
                    if inner.focus_rate.is_none() {
                        inner.focus_rate = Some(chunk.sample_rate_hz);
                    }
                    if inner.focus_rate == Some(chunk.sample_rate_hz) {
                        inner
                            .focus_pending
                            .entry(tap.handle.id)
                            .or_default()
                            .extend(chunk.samples.iter().copied());
                    } else {
                        // Rate disagreement should be impossible (every family
                        // tap hears the same output device); dropping loudly
                        // beats writing a wav at the wrong rate.
                        eprintln!(
                            "savi: tap {} rate {} != mix rate {:?} — chunk \
                                 dropped",
                            tap.handle.bundle_id,
                            chunk.sample_rate_hz,
                            inner.focus_rate
                        );
                    }
                } else if ambient_gated {
                    // Undelivered ctrl ahead of us — dropping beats reordering.
                } else if let Some(tx) = &inner.ambient_tx {
                    match tx.try_send(AmbientEvent::Chunk(TaggedChunk {
                        bundle_id: tap.handle.bundle_id.clone(),
                        owner: tap.handle.owner,
                        chunk,
                    })) {
                        Ok(()) | Err(TrySendError::Full(_)) => {}
                        Err(TrySendError::Disconnected(_)) => {
                            drop_ambient = true
                        }
                    }
                }
            }
        }
        if focused {
            Self::emit_focused_mix(inner);
        }
        if drop_ambient {
            inner.ambient_tx = None;
            inner.ambient_ctrl.clear();
        }
        got
    }

    /// Sum the queued family-tap samples and send one mixed chunk downstream.
    ///
    /// Emits the span every LIVE tap has delivered (the queues' common
    /// prefix), so streams stay time-aligned. A tap that stops delivering
    /// (its process died mid-session) would stall that minimum forever, so
    /// once the deepest queue holds more than [`FOCUS_LAGGARD_MS`] the empty
    /// laggards are treated as silent and the mix moves on — the rescan
    /// removes dead taps within a few seconds.
    fn emit_focused_mix(inner: &mut HubInner) {
        let Some(rate) = inner.focus_rate else { return };

        // Queues for taps that no longer exist would count toward the minimum
        // forever; forget them.
        let live: std::collections::HashSet<u32> =
            inner.taps.keys().copied().collect();
        inner.focus_pending.retain(|id, _| live.contains(id));
        if inner.focus_pending.is_empty() {
            return;
        }

        let laggard_samples =
            (rate as usize * FOCUS_LAGGARD_MS as usize) / 1_000;
        let min = inner
            .focus_pending
            .values()
            .map(|q| q.len())
            .min()
            .unwrap_or(0);
        let max = inner
            .focus_pending
            .values()
            .map(|q| q.len())
            .max()
            .unwrap_or(0);
        let take = if min > 0 {
            min
        } else if max >= laggard_samples {
            // Only non-empty queues participate; the silent laggard is zeros.
            inner
                .focus_pending
                .values()
                .map(|q| q.len())
                .filter(|&n| n > 0)
                .min()
                .unwrap_or(0)
        } else {
            0
        };
        if take == 0 {
            return;
        }

        let mut mixed = vec![0.0f32; take];
        // Attribution for the "recording from …" surface: whoever carried the
        // most energy in this span.
        let mut loudest: Option<(f32, u32)> = None;
        for (id, queue) in inner.focus_pending.iter_mut() {
            if queue.is_empty() {
                continue;
            }
            let mut energy = 0.0f32;
            for slot in mixed.iter_mut().take(queue.len().min(take)) {
                // take() bounds the pops; a non-empty queue shorter than
                // `take` cannot happen when min > 0, and contributes what it
                // has on the laggard path.
                if let Some(s) = queue.pop_front() {
                    *slot += s;
                    energy += s * s;
                }
            }
            if loudest.is_none_or(|(e, _)| energy > e) {
                loudest = Some((energy, *id));
            }
        }

        let source_app = loudest
            .and_then(|(_, id)| inner.taps.get(&id))
            .map(|tap| tap.handle.bundle_id.clone());
        if let Some(tx) = &inner.focus_tx {
            let _ = tx.try_send(AudioChunk {
                samples: mixed,
                sample_rate_hz: rate,
                source_app,
                captured_at_ms: savi_core::event::now_ms(),
            }); // engine stalled → drop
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

/// Adapts a hub focus to the capture engine's `CaptureSource` seam: `start`
/// focuses (synchronously — the zero-delay guarantee), `stop` unfocuses,
/// `poll_chunk` drains the focused stream. The engine and its tests are
/// untouched by the hub's existence.
pub struct HubCaptureSource {
    hub: Arc<TapHub>,
    prefixes: &'static [&'static str],
    handle: Option<FocusHandle>,
}

impl HubCaptureSource {
    pub fn new(hub: Arc<TapHub>, prefixes: &'static [&'static str]) -> Self {
        Self {
            hub,
            prefixes,
            handle: None,
        }
    }
}

impl CaptureSource for HubCaptureSource {
    fn name(&self) -> &'static str {
        "tap-hub-focus"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        if self.handle.is_none() {
            self.handle = Some(self.hub.focus(self.prefixes)?);
        }
        Ok(())
    }

    fn stop(&mut self) {
        self.handle = None; // Drop → unfocus → ambient resumes
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        self.handle.as_ref()?.try_chunk()
    }

    fn recover(&mut self) -> Result<bool, CaptureError> {
        let Some(handle) = &self.handle else {
            return Ok(false);
        };
        let result = self.hub.recover_focus();
        // Discard audio queued before the rebuild. The engine re-anchors the
        // next segment, so old samples cannot acquire its new timestamp.
        for _ in 0..CHANNEL_CAP {
            if handle.try_chunk().is_none() {
                break;
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    /// Endless per-process source; records whether stop() was called.
    struct FakeTap {
        bundle: String,
        running: bool,
        stopped: Arc<AtomicBool>,
    }

    impl CaptureSource for FakeTap {
        fn name(&self) -> &'static str {
            "fake-tap"
        }
        fn start(&mut self) -> Result<(), CaptureError> {
            self.running = true;
            Ok(())
        }
        fn stop(&mut self) {
            self.running = false;
            self.stopped.store(true, Ordering::Relaxed);
        }
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            if !self.running {
                return None;
            }
            Some(AudioChunk {
                samples: vec![0.25; 100],
                sample_rate_hz: 16_000,
                source_app: Some(self.bundle.clone()),
                captured_at_ms: 0,
            })
        }
    }

    struct Fixture {
        hub: Arc<TapHub>,
        spotify_stopped: Arc<AtomicBool>,
        #[allow(dead_code)]
        // symmetry with spotify_stopped; not asserted today
        chrome_stopped: Arc<AtomicBool>,
    }

    /// Two processes: Spotify always listed; Chrome listed from the
    /// `chrome_from_call`-th enumeration onward (simulating the audio helper
    /// appearing on first sound).
    fn fixture(chrome_from_call: usize) -> Fixture {
        let spotify_stopped = Arc::new(AtomicBool::new(false));
        let chrome_stopped = Arc::new(AtomicBool::new(false));
        let calls = Arc::new(AtomicUsize::new(0));

        let s1 = spotify_stopped.clone();
        let s2 = chrome_stopped.clone();
        let spawner: TapSpawner = Box::new(move |handle| {
            let stopped = if handle.bundle_id.contains("spotify") {
                s1.clone()
            } else {
                s2.clone()
            };
            Ok(Box::new(FakeTap {
                bundle: handle.bundle_id.clone(),
                running: false,
                stopped,
            }))
        });
        let enumerator: ProcessEnumerator = Box::new(move || {
            let n = calls.fetch_add(1, Ordering::Relaxed);
            let mut procs = vec![ProcessHandle {
                id: 1,
                bundle_id: "com.spotify.client".into(),
                owner: ProcessOwner::Other,
            }];
            if n + 1 >= chrome_from_call {
                procs.push(ProcessHandle {
                    id: 2,
                    bundle_id: "com.google.Chrome.helper".into(),
                    owner: ProcessOwner::Other,
                });
            }
            procs
        });
        let hub = TapHub::new_with_intervals(
            spawner,
            enumerator,
            Duration::from_millis(2),
            Duration::from_millis(25),
        );
        Fixture {
            hub,
            spotify_stopped,
            chrome_stopped,
        }
    }

    fn wait_for<F: FnMut() -> bool>(what: &str, mut cond: F) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !cond() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn background_switch_preserves_explicit_capture() {
        let f = fixture(1);
        f.hub.set_ambient_enabled(false);
        let rx = f.hub.start_ambient();
        let focus = f
            .hub
            .focus(crate::tap::browser_prefixes(Some("chrome")))
            .unwrap();
        assert!(f.hub.is_focused());
        drop(focus);
        assert!(f.hub.inner.lock().unwrap().taps.is_empty());
        f.hub.set_ambient_enabled(true);
        wait_for("resumed", || {
            matches!(rx.try_recv(), Ok(AmbientEvent::Chunk(_)))
        });
        f.hub.set_ambient_enabled(false);
        assert!(f.hub.inner.lock().unwrap().taps.is_empty());
        f.hub.shutdown();
    }

    #[test]
    fn ambient_mode_streams_all_processes_tagged() {
        let f = fixture(1);
        let rx = f.hub.start_ambient();
        let mut seen = std::collections::HashSet::new();
        wait_for("both bundles to stream", || {
            while let Ok(event) = rx.try_recv() {
                if let AmbientEvent::Chunk(c) = event {
                    seen.insert(c.bundle_id);
                }
            }
            seen.contains("com.spotify.client")
                && seen.contains("com.google.Chrome.helper")
        });
        f.hub.shutdown();
    }

    #[test]
    fn recovery_replaces_same_process_taps_without_leaving_focus() {
        let f = fixture(1);
        let mut source = HubCaptureSource::new(
            f.hub.clone(),
            crate::tap::browser_prefixes(Some("chrome")),
        );
        source.start().unwrap();
        assert!(!f.chrome_stopped.load(Ordering::Relaxed));
        assert!(source.recover().unwrap());
        assert!(
            f.chrome_stopped.load(Ordering::Relaxed),
            "old tap must be torn down even with unchanged process id"
        );
        assert!(f.hub.is_focused());
        assert_eq!(f.hub.tapped_bundles(), vec!["com.google.Chrome.helper"]);
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut audible = false;
        while Instant::now() < deadline {
            if let Some(c) = source.poll_chunk() {
                audible = c.samples.iter().any(|x| *x > 0.1);
                if audible {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        source.stop();
        f.hub.shutdown();
        assert!(audible, "same receiver must receive rebuilt tap audio");
    }

    #[test]
    fn focus_is_synchronous_and_exclusive() {
        let f = fixture(1);
        let ambient = f.hub.start_ambient();
        wait_for("ambient streaming", || {
            matches!(ambient.try_recv(), Ok(AmbientEvent::Chunk(_)))
        });

        let focus = f.hub.focus(crate::tap::browser_prefixes(None)).unwrap();
        assert!(f.hub.is_focused());
        // Synchronous attach: chunks flow without waiting for any rescan tick.
        wait_for("focused chrome chunks", || {
            focus.try_chunk().map(|c| {
                c.source_app == Some("com.google.Chrome.helper".into())
            }) == Some(true)
        });
        assert!(
            f.spotify_stopped.load(Ordering::Relaxed),
            "spotify tap must stop on focus"
        );

        // Ambient sees the pause and then no more chunks.
        let mut paused = false;
        wait_for("pause event", || {
            while let Ok(event) = ambient.try_recv() {
                if matches!(event, AmbientEvent::Paused) {
                    paused = true;
                }
            }
            paused
        });
        std::thread::sleep(Duration::from_millis(20));
        while let Ok(event) = ambient.try_recv() {
            assert!(
                !matches!(event, AmbientEvent::Chunk(_)),
                "no ambient chunks while focused"
            );
        }
        drop(focus);
        f.hub.shutdown();
    }

    #[test]
    fn unfocus_resumes_ambient() {
        let f = fixture(1);
        let ambient = f.hub.start_ambient();
        let focus = f.hub.focus(crate::tap::browser_prefixes(None)).unwrap();
        drop(focus);
        assert!(!f.hub.is_focused());

        let mut resumed = false;
        let mut spotify_again = false;
        wait_for("resume + spotify chunks", || {
            while let Ok(event) = ambient.try_recv() {
                match event {
                    AmbientEvent::Resumed => resumed = true,
                    AmbientEvent::Chunk(c)
                        if resumed && c.bundle_id.contains("spotify") =>
                    {
                        spotify_again = true;
                    }
                    _ => {}
                }
            }
            resumed && spotify_again
        });
        f.hub.shutdown();
    }

    #[test]
    fn focus_with_no_match_is_ok_and_attaches_on_rescan() {
        // Chrome appears only from the 3rd enumeration.
        let f = fixture(3);
        let focus = f.hub.focus(crate::tap::browser_prefixes(None)).unwrap();
        assert!(f.hub.is_focused(), "empty match still focuses");
        wait_for("chrome to attach via rescan", || {
            focus.try_chunk().is_some()
        });
        drop(focus);
        f.hub.shutdown();
    }

    #[test]
    fn a_focus_that_matches_nothing_is_not_silent_about_it() {
        // The quietest failure there is: focus finds no process, the capture
        // still reports itself recording, every announced segment file stays
        // zero bytes, and the first sign of trouble is ffmpeg calling those
        // files corrupt at finish. The hub is where the answer lives.
        let spawner: TapSpawner = Box::new(|_| {
            Ok(Box::new(ValueTap {
                value: 0.1,
                running: false,
            }))
        });
        // Audio processes exist, none of them a browser.
        let enumerator: ProcessEnumerator = Box::new(|| {
            vec![ProcessHandle {
                id: 9,
                bundle_id: "Discord.exe".into(),
                owner: ProcessOwner::Other,
            }]
        });
        let hub = TapHub::new_with_intervals(
            spawner,
            enumerator,
            Duration::from_millis(2),
            Duration::from_millis(5),
        );
        let focus = hub
            .focus(crate::tap::browser_prefixes(Some("chrome")))
            .unwrap();
        // No members, so no audio can ever arrive — which is exactly the
        // state that used to reach the user as an unreadable wav.
        std::thread::sleep(Duration::from_millis(60));
        assert!(
            focus.try_chunk().is_none(),
            "a hub with no matching tap must not invent audio"
        );
        drop(focus);
    }

    #[test]
    fn focus_mixes_family_taps_instead_of_interleaving_their_streams() {
        // Two Chrome INSTANCES → two audio-service processes with the same
        // bundle family. One plays the movie; the other is a silent
        // registered audio client whose IOProc keeps delivering zero-buffers
        // (a Chrome that played anything earlier stays registered all day).
        // Concatenating both streams into the capture channel interleaves
        // ~100 ms of audio with ~100 ms of silence — the comb that shredded a
        // real movie capture. Focused capture must MIX the family instead:
        // sum(movie, zeros) = movie, contiguous.
        let spawner: TapSpawner = Box::new(move |handle| {
            let value = if handle.id == 2 { 0.25 } else { 0.0 };
            Ok(Box::new(ValueTap {
                value,
                running: false,
            }))
        });
        let enumerator: ProcessEnumerator = Box::new(|| {
            vec![
                ProcessHandle {
                    id: 2,
                    bundle_id: "com.google.Chrome.helper".into(),
                    owner: ProcessOwner::Other,
                },
                ProcessHandle {
                    id: 3,
                    bundle_id: "com.google.Chrome.helper".into(),
                    owner: ProcessOwner::Other,
                },
            ]
        });
        let hub = TapHub::new_with_intervals(
            spawner,
            enumerator,
            Duration::from_millis(2),
            Duration::from_millis(25),
        );

        let focus = hub.focus(crate::tap::browser_prefixes(None)).unwrap();
        let mut chunks = 0;
        let mut samples = 0usize;
        wait_for("mixed focused audio", || {
            while let Some(chunk) = focus.try_chunk() {
                assert!(
                    chunk.samples.iter().all(|s| (s - 0.25).abs() < 1e-6),
                    "a silent family tap leaked into the capture stream: {:?}",
                    &chunk.samples[..4.min(chunk.samples.len())]
                );
                chunks += 1;
                samples += chunk.samples.len();
            }
            chunks >= 10
        });
        assert!(samples > 0);
        hub.shutdown();
    }

    /// Endless source emitting a constant sample value — a stand-in for "the
    /// movie" (non-zero) vs "a silent registered audio client" (zero).
    struct ValueTap {
        value: f32,
        running: bool,
    }

    impl CaptureSource for ValueTap {
        fn name(&self) -> &'static str {
            "value-tap"
        }
        fn start(&mut self) -> Result<(), CaptureError> {
            self.running = true;
            Ok(())
        }
        fn stop(&mut self) {
            self.running = false;
        }
        fn poll_chunk(&mut self) -> Option<AudioChunk> {
            if !self.running {
                return None;
            }
            Some(AudioChunk {
                samples: vec![self.value; 100],
                sample_rate_hz: 16_000,
                source_app: Some("com.google.Chrome.helper".into()),
                captured_at_ms: 0,
            })
        }
    }

    #[test]
    fn hub_capture_source_adapts_the_trait() {
        let f = fixture(1);
        let ambient = f.hub.start_ambient();
        let mut source = HubCaptureSource::new(
            f.hub.clone(),
            crate::tap::browser_prefixes(None),
        );

        source.start().unwrap();
        assert!(f.hub.is_focused());
        wait_for("chunks through the CaptureSource seam", || {
            source.poll_chunk().is_some()
        });

        source.stop();
        assert!(!f.hub.is_focused());
        let mut resumed = false;
        wait_for("ambient resumed after source stop", || {
            while let Ok(event) = ambient.try_recv() {
                if matches!(event, AmbientEvent::Resumed) {
                    resumed = true;
                }
            }
            resumed
        });
        f.hub.shutdown();
    }
}
