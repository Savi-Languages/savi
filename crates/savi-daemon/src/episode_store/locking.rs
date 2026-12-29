use super::*;

/// The lock that makes ONE episode store's read-modify-write atomic. Hold it
/// from the read that opens the store to the last write that persists it —
/// [`crate::capture::finish_session`] holds it from `open_or_create` through
/// [`rebuild_deliverable`].
///
/// Two finishes of the same episode DO overlap in practice. The extension is
/// an MV3 service worker: the browser tears it down, the worker comes back,
/// sees its session gone, resumes the same working directory and finishes
/// again — while the first finish is still condensing, which for a 45-minute
/// episode is minutes of ffmpeg. Unserialized they interleave three ways,
/// all three observed on one real episode (netflix_81766269, three finishes
/// inside two minutes):
///
///   - LOST TAKES. Each finish holds its own [`EpisodeRecord`] and the last
///     `persist` wins, dropping the other's take from `take_order`. Its audio
///     is then orphaned on disk AND `next_take_seq` points at a take
///     directory that already exists — so the NEXT take silently overwrites
///     it. The store was found in exactly that state: `take-0003` on disk,
///     absent from `takeOrder`, with `nextTakeSeq: 3`.
///   - A CLOBBERED MASTER. Both rebuilds stitched to one fixed `master.wav`
///     and deleted it when done, so the other's ffmpeg read a file that was
///     no longer there (`status 254 ... No such file or directory`). The
///     unique name in [`rebuild_deliverable`] now fixes that independently —
///     this lock stops the work from being duplicated at all.
///   - A HALF-WRITTEN DELIVERABLE. Both condenses write the same
///     `<show>/<episode>.m4a`.
///
/// Re-entrant: the lock is taken at every entry point that touches a store,
/// and those entry points nest (`finish_session` → `rebuild_deliverable`) on
/// one thread. Blocking, and deliberately so — a second finish should WAIT
/// and then append its take to a freshly-read record, not fail.
///
/// The registry is keyed by capture id (one entry per episode ever touched
/// this process) and never pruned; an entry is a pointer and two words.
pub fn store_lock(capture_id: &str) -> Arc<StoreLock> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<StoreLock>>>> =
        OnceLock::new();
    let registry = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut registry = registry.lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(
        registry
            .entry(capture_id.to_string())
            .or_insert_with(|| Arc::new(StoreLock::new())),
    )
}

pub(super) fn library_id_key(id: &str) -> String {
    if cfg!(windows) {
        id.to_lowercase()
    } else {
        id.to_owned()
    }
}

/// Reservation shared by vacant-path writers and new take stores.
pub(crate) fn library_id_lock(library: &Path, id: &str) -> Arc<StoreLock> {
    store_lock(&library_id_key(&format!(
        "@library-id:{}/{id}",
        library.display()
    )))
}

pub(crate) fn recording_lock(
    library: &Path,
    id: &str,
    capture_id: Option<&str>,
) -> Arc<StoreLock> {
    capture_id.map_or_else(|| library_id_lock(library, id), store_lock)
}

/// A RE-ENTRANT mutex guarding one episode store (see [`store_lock`]).
///
/// Re-entrancy is the point: the lock is taken at every entry point that
/// touches a store, and those entry points nest — `finish_session` holds it
/// from `open_or_create` through the [`rebuild_deliverable`] that takes it
/// again on the same thread. A plain `Mutex` deadlocks there, and the
/// alternative (an undocumentable "the caller already holds this" contract on
/// a `pub fn`) is exactly the kind of invariant that gets lost.
///
/// `std::sync::ReentrantLock` would do this, but it is still unstable.
pub struct StoreLock {
    state: Mutex<StoreLockState>,
    free: Condvar,
}

struct StoreLockState {
    holder: Option<std::thread::ThreadId>,
    depth: usize,
    pending_finishes: usize,
    finished_generation: Option<u32>,
    published_capture_subtitles: Option<(u32, String)>,
}

impl StoreLock {
    pub(super) fn new() -> Self {
        StoreLock {
            state: Mutex::new(StoreLockState {
                holder: None,
                depth: 0,
                pending_finishes: 0,
                finished_generation: None,
                published_capture_subtitles: None,
            }),
            free: Condvar::new(),
        }
    }

    /// Register a capture finish before it leaves the manager. Unlike
    /// `waiters`, this counts only finishes that still need the shared capture
    /// directory; an edit/delete/import waiting on the store lock must not
    /// keep that directory alive for the orphan sweeper to replay later.
    pub(crate) fn register_finish(self: &Arc<Self>) -> PendingFinish {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending_finishes += 1;
        PendingFinish {
            lock: Some(Arc::clone(self)),
        }
    }

    pub(crate) fn pending_finishes(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending_finishes
    }

    /// These two methods are called while holding the episode store guard.
    /// The watermark only describes overlapping capture finishes.
    pub(crate) fn newer_capture_subtitle_format(
        &self,
        generation: u32,
    ) -> Option<String> {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .published_capture_subtitles
            .as_ref()
            .filter(|(published, _)| *published > generation)
            .map(|(_, format)| format.clone())
    }

    pub(crate) fn note_capture_subtitles(&self, generation: u32, format: &str) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.pending_finishes != 0 {
            state.published_capture_subtitles =
                Some((generation, format.into()));
        }
    }

    fn release_finish(&self, success: Option<u32>) -> Option<u32> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.finished_generation = state.finished_generation.max(success);
        state.pending_finishes -= 1;
        if state.pending_finishes != 0 {
            return None;
        }
        state.published_capture_subtitles = None;
        state.finished_generation.take()
    }

    #[cfg(test)]
    pub(crate) fn held_by_current_thread(&self) -> bool {
        self.state.lock().unwrap().holder == Some(std::thread::current().id())
    }

    /// Block until this thread owns the store. A thread that already owns it
    /// takes a nested guard and returns immediately.
    pub fn lock(&self) -> StoreGuard<'_> {
        let me = std::thread::current().id();
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        while state.depth > 0 && state.holder != Some(me) {
            state = self.free.wait(state).unwrap_or_else(|e| e.into_inner());
        }
        state.holder = Some(me);
        state.depth += 1;
        StoreGuard {
            lock: self,
            _not_send: std::marker::PhantomData,
        }
    }
}

/// Exact lifetime of one finish that may still read the capture working dir.
/// Dropping the permit on every exit path (success, fallback, join error or
/// panic unwind) makes cleanup accounting fail-safe without conflating other
/// store-lock users with queued finishes.
pub struct PendingFinish {
    pub(super) lock: Option<Arc<StoreLock>>,
}

impl PendingFinish {
    pub(crate) fn complete(mut self, success: Option<u32>) -> Option<u32> {
        self.lock.take().unwrap().release_finish(success)
    }
}

impl Drop for PendingFinish {
    fn drop(&mut self) {
        if let Some(lock) = self.lock.take() {
            lock.release_finish(None);
        }
    }
}

/// Ownership of one episode store, released on drop. Deliberately `!Send`:
/// the depth count is per-thread, so a guard that moved between threads (by
/// being held across an `.await`) would hand ownership to a thread that never
/// took it.
pub struct StoreGuard<'a> {
    pub(super) lock: &'a StoreLock,
    _not_send: std::marker::PhantomData<*const ()>,
}

impl Drop for StoreGuard<'_> {
    fn drop(&mut self) {
        let mut state =
            self.lock.state.lock().unwrap_or_else(|e| e.into_inner());
        state.depth -= 1;
        if state.depth == 0 {
            state.holder = None;
            self.lock.free.notify_one();
        }
    }
}

// ── Take-level overlap resolution ────────────────────────────────────────
