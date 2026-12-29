use super::*;

/// One snapshot of every running process: pid → (executable name, parent).
///
/// Taken in one shot rather than per-process because the hub rescans every
/// few seconds and asks about a dozen pids each time. The executable name
/// comes from the snapshot too, not from `QueryFullProcessImageName`, which
/// needs a handle the OS may refuse for protected processes — and a browser
/// we cannot name is a browser we cannot tap.
pub(super) struct ProcessTable {
    pub(super) names: HashMap<u32, String>,
    pub(super) parents: HashMap<u32, u32>,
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
    pub(super) fn owner(&self, pid: u32, own_pid: u32) -> ProcessOwner {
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
pub(super) fn is_ordinary_idle(
    skipped_system: u32,
    skipped_unnamed: u32,
) -> bool {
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
