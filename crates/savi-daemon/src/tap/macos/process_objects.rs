use super::*;

/// All process objects the HAL knows (macOS 14.0+). Variable-length, so
/// sized with `AudioObjectGetPropertyDataSize` first.
fn list_process_objects() -> Result<Vec<ffi::AudioObjectID>, CaptureError> {
    let address = ffi::AudioObjectPropertyAddress {
        mSelector: ffi::kAudioHardwarePropertyProcessObjectList,
        mScope: ffi::kAudioObjectPropertyScopeGlobal,
        mElement: ffi::kAudioObjectPropertyElementMain,
    };
    let mut size = 0u32;
    let status = unsafe {
        ffi::AudioObjectGetPropertyDataSize(
            ffi::kAudioObjectSystemObject,
            &address,
            0,
            std::ptr::null(),
            &mut size,
        )
    };
    if status != 0 {
        return Err(unavailable(format!(
            "AudioObjectGetPropertyDataSize(process list) failed: {}",
            status_desc(status)
        )));
    }
    let mut ids = vec![
        ffi::kAudioObjectUnknown;
        (size as usize)
            / std::mem::size_of::<ffi::AudioObjectID>()
    ];
    if ids.is_empty() {
        return Ok(ids);
    }
    let status = unsafe {
        ffi::AudioObjectGetPropertyData(
            ffi::kAudioObjectSystemObject,
            &address,
            0,
            std::ptr::null(),
            &mut size,
            ids.as_mut_ptr() as *mut c_void,
        )
    };
    if status != 0 {
        return Err(unavailable(format!(
            "AudioObjectGetPropertyData(process list) failed: {}",
            status_desc(status)
        )));
    }
    ids.truncate((size as usize) / std::mem::size_of::<ffi::AudioObjectID>());
    Ok(ids)
}

/// The process object's bundle id, when it has one (unbundled binaries and
/// vanished processes yield `None`).
fn process_bundle_id(object: ffi::AudioObjectID) -> Option<String> {
    get_string_property(object, ffi::kAudioProcessPropertyBundleID)
        .ok()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
}

/// The OS process id behind an audio process object.
fn process_pid(object: ffi::AudioObjectID) -> Option<libc::pid_t> {
    get_property(object, ffi::kAudioProcessPropertyPID, -1 as libc::pid_t)
        .ok()
        .filter(|pid| *pid > 0)
}

/// The app that owns a process — for an XPC helper, the host app; for an
/// ordinary app, itself. `None` when the platform won't say.
pub(super) fn responsible_pid(pid: libc::pid_t) -> Option<libc::pid_t> {
    let f = ffi::responsible_for_fn()?;
    let out = unsafe { f(pid) };
    if out > 0 {
        Some(out)
    } else {
        None
    }
}

/// The pid every "is this ours?" comparison is made against, resolved once.
///
/// Our *responsible* pid rather than our own: the daemon runs inside the Tauri
/// app, and asking for the responsible process is what makes the comparison
/// hold either way — an app is responsible for itself, so this is the app's
/// pid whether the daemon is the app or a helper of it. Exactly the value the
/// app's own WKWebView helper reports.
pub(crate) fn own_responsible_pid() -> Option<libc::pid_t> {
    static OWN: std::sync::OnceLock<Option<libc::pid_t>> =
        std::sync::OnceLock::new();
    *OWN.get_or_init(|| responsible_pid(unsafe { libc::getpid() }))
}

/// Whose audio this process emits. `Unknown` whenever the lookup fails at any
/// step: callers treat that as "might be ours" rather than guessing.
fn process_owner(object: ffi::AudioObjectID) -> ProcessOwner {
    let (Some(own), Some(theirs)) = (
        own_responsible_pid(),
        process_pid(object).and_then(responsible_pid),
    ) else {
        return ProcessOwner::Unknown;
    };
    if own == theirs {
        ProcessOwner::SelfApp
    } else {
        ProcessOwner::Other
    }
}

/// All audio-client processes with a bundle id, as hub handles.
pub(crate) fn enumerate_audio_processes() -> Vec<crate::tap::hub::ProcessHandle>
{
    list_process_objects()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|id| {
            process_bundle_id(id).map(|bundle_id| {
                crate::tap::hub::ProcessHandle {
                    id,
                    bundle_id,
                    owner: process_owner(id),
                }
            })
        })
        .collect()
}
