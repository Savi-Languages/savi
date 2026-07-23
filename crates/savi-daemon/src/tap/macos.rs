//! macOS system-audio capture via Core Audio process taps (macOS 14.4+).
//!
//! Pipeline: a global mono-mixdown `CATapDescription` (excluding no
//! processes) → `AudioHardwareCreateProcessTap` → a private aggregate device
//! clocked by the default output device with the tap in its tap list → an
//! `AudioDeviceCreateIOProcID` callback that hands tapped buffers to a
//! bounded channel → `poll_chunk` assembles ~100 ms mono `AudioChunk`s.
//!
//! The tap entry points are resolved with `dlsym` at runtime so the binary
//! still launches on macOS < 14.4; `start()` then returns
//! `CaptureError::Unavailable` instead of the process failing to load.
//!
//! First use triggers the system-audio recording TCC prompt. A bundled app
//! must declare `NSAudioCaptureUsageDescription` in Info.plist; unbundled
//! dev binaries attribute the prompt to the invoking terminal.
//!
//! Samples never leave the process: chunks feed the local VAD/Whisper
//! pipeline only, per the no-raw-audio-off-device product promise.

use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError};

use core_foundation::array::CFArray;
use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};

use super::{AudioChunk, CaptureError, CaptureSource};
use savi_core::event::now_ms;

mod ffi {
    #![allow(non_snake_case, non_upper_case_globals, clippy::upper_case_acronyms)]

    use std::ffi::{c_char, c_void, CStr};

    use core_foundation::dictionary::CFDictionaryRef;

    pub type OSStatus = i32;
    pub type AudioObjectID = u32;

    pub const kAudioObjectSystemObject: AudioObjectID = 1;
    pub const kAudioObjectUnknown: AudioObjectID = 0;

    pub const fn fourcc(b: &[u8; 4]) -> u32 {
        u32::from_be_bytes(*b)
    }

    pub const kAudioObjectPropertyScopeGlobal: u32 = fourcc(b"glob");
    pub const kAudioObjectPropertyElementMain: u32 = 0;
    pub const kAudioHardwarePropertyDefaultOutputDevice: u32 = fourcc(b"dOut");
    pub const kAudioDevicePropertyDeviceUID: u32 = fourcc(b"uid ");
    pub const kAudioTapPropertyUID: u32 = fourcc(b"tuid");
    pub const kAudioTapPropertyFormat: u32 = fourcc(b"tfmt");
    // Process objects (macOS 14.0+): every audio-client process the HAL knows.
    pub const kAudioHardwarePropertyProcessObjectList: u32 = fourcc(b"prs#");
    pub const kAudioProcessPropertyBundleID: u32 = fourcc(b"pbid");

    pub const kAudioFormatLinearPCM: u32 = fourcc(b"lpcm");
    pub const kAudioFormatFlagIsFloat: u32 = 1;

    #[repr(C)]
    pub struct AudioObjectPropertyAddress {
        pub mSelector: u32,
        pub mScope: u32,
        pub mElement: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct AudioStreamBasicDescription {
        pub mSampleRate: f64,
        pub mFormatID: u32,
        pub mFormatFlags: u32,
        pub mBytesPerPacket: u32,
        pub mFramesPerPacket: u32,
        pub mBytesPerFrame: u32,
        pub mChannelsPerFrame: u32,
        pub mBitsPerChannel: u32,
        pub mReserved: u32,
    }

    #[repr(C)]
    pub struct AudioBuffer {
        pub mNumberChannels: u32,
        pub mDataByteSize: u32,
        pub mData: *mut c_void,
    }

    #[repr(C)]
    pub struct AudioBufferList {
        pub mNumberBuffers: u32,
        /// Variable-length in C; index only through `mNumberBuffers`.
        pub mBuffers: [AudioBuffer; 1],
    }

    /// Opaque: only ever handled behind a pointer.
    #[repr(C)]
    pub struct AudioTimeStamp {
        _private: [u8; 0],
    }

    pub type AudioDeviceIOProc = unsafe extern "C" fn(
        inDevice: AudioObjectID,
        inNow: *const AudioTimeStamp,
        inInputData: *const AudioBufferList,
        inInputTime: *const AudioTimeStamp,
        outOutputData: *mut AudioBufferList,
        inOutputTime: *const AudioTimeStamp,
        inClientData: *mut c_void,
    ) -> OSStatus;

    pub type AudioDeviceIOProcID = Option<AudioDeviceIOProc>;

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        pub fn AudioObjectGetPropertyDataSize(
            inObjectID: AudioObjectID,
            inAddress: *const AudioObjectPropertyAddress,
            inQualifierDataSize: u32,
            inQualifierData: *const c_void,
            outDataSize: *mut u32,
        ) -> OSStatus;
        pub fn AudioObjectGetPropertyData(
            inObjectID: AudioObjectID,
            inAddress: *const AudioObjectPropertyAddress,
            inQualifierDataSize: u32,
            inQualifierData: *const c_void,
            ioDataSize: *mut u32,
            outData: *mut c_void,
        ) -> OSStatus;
        pub fn AudioHardwareCreateAggregateDevice(
            inDescription: CFDictionaryRef,
            outDeviceID: *mut AudioObjectID,
        ) -> OSStatus;
        pub fn AudioHardwareDestroyAggregateDevice(inDeviceID: AudioObjectID) -> OSStatus;
        pub fn AudioDeviceCreateIOProcID(
            inDevice: AudioObjectID,
            inProc: AudioDeviceIOProc,
            inClientData: *mut c_void,
            outIOProcID: *mut AudioDeviceIOProcID,
        ) -> OSStatus;
        pub fn AudioDeviceDestroyIOProcID(
            inDevice: AudioObjectID,
            inIOProcID: AudioDeviceIOProcID,
        ) -> OSStatus;
        pub fn AudioDeviceStart(inDevice: AudioObjectID, inProcID: AudioDeviceIOProcID) -> OSStatus;
        pub fn AudioDeviceStop(inDevice: AudioObjectID, inProcID: AudioDeviceIOProcID) -> OSStatus;
    }

    pub type CreateProcessTapFn =
        unsafe extern "C" fn(*mut c_void /* CATapDescription* */, *mut AudioObjectID) -> OSStatus;
    pub type DestroyProcessTapFn = unsafe extern "C" fn(AudioObjectID) -> OSStatus;

    /// `AudioHardwareCreateProcessTap`/`DestroyProcessTap` exist only on
    /// macOS 14.4+. Resolving them at runtime keeps the binary loadable on
    /// older systems (a strong link would abort at launch under dyld).
    pub fn tap_fns() -> Option<(CreateProcessTapFn, DestroyProcessTapFn)> {
        unsafe {
            let create = libc::dlsym(libc::RTLD_DEFAULT, c"AudioHardwareCreateProcessTap".as_ptr());
            let destroy =
                libc::dlsym(libc::RTLD_DEFAULT, c"AudioHardwareDestroyProcessTap".as_ptr());
            if create.is_null() || destroy.is_null() {
                return None;
            }
            Some((
                std::mem::transmute::<*mut c_void, CreateProcessTapFn>(create),
                std::mem::transmute::<*mut c_void, DestroyProcessTapFn>(destroy),
            ))
        }
    }

    // Minimal Objective-C shim — just enough to build a CATapDescription.
    // Each call site transmutes objc_msgSend to the exact signature it
    // needs, the same trick the pre-objc2 `objc` crate used.
    #[link(name = "objc")]
    extern "C" {
        pub fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *const c_void;
        fn objc_msgSend();
    }

    pub fn sel(name: &CStr) -> *const c_void {
        unsafe { sel_registerName(name.as_ptr()) }
    }

    pub unsafe fn send0(obj: *mut c_void, sel: *const c_void) -> *mut c_void {
        let f: unsafe extern "C" fn(*mut c_void, *const c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel)
    }

    pub unsafe fn send0_void(obj: *mut c_void, sel: *const c_void) {
        let f: unsafe extern "C" fn(*mut c_void, *const c_void) =
            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel)
    }

    pub unsafe fn send1(obj: *mut c_void, sel: *const c_void, a: *mut c_void) -> *mut c_void {
        let f: unsafe extern "C" fn(*mut c_void, *const c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel, a)
    }

    pub unsafe fn send1_void(obj: *mut c_void, sel: *const c_void, a: *mut c_void) {
        let f: unsafe extern "C" fn(*mut c_void, *const c_void, *mut c_void) =
            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel, a)
    }

    pub unsafe fn send_bool_void(obj: *mut c_void, sel: *const c_void, v: bool) {
        let f: unsafe extern "C" fn(*mut c_void, *const c_void, i8) =
            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel, v as i8)
    }

    pub unsafe fn responds_to(obj: *mut c_void, candidate: *const c_void) -> bool {
        let f: unsafe extern "C" fn(*mut c_void, *const c_void, *const c_void) -> i8 =
            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel(c"respondsToSelector:"), candidate) != 0
    }
}

fn unavailable(msg: impl Into<String>) -> CaptureError {
    CaptureError::Unavailable(msg.into())
}

/// Render an OSStatus with its fourcc spelling when printable, e.g.
/// `1852797029 ('nope')` — Core Audio errors are usually fourcc codes.
fn status_desc(status: i32) -> String {
    let bytes = (status as u32).to_be_bytes();
    if bytes.iter().all(|b| b.is_ascii_graphic() || *b == b' ') {
        format!("{} ('{}')", status, String::from_utf8_lossy(&bytes))
    } else {
        status.to_string()
    }
}

/// Average interleaved frames down to mono, appending to `out`.
fn downmix_interleaved(samples: &[f32], channels: usize, out: &mut Vec<f32>) {
    let channels = channels.max(1);
    for frame in samples.chunks_exact(channels) {
        out.push(frame.iter().sum::<f32>() / channels as f32);
    }
}

/// Average same-length planes (one channel each) down to mono, appending to
/// `out`. Truncates to the shortest plane.
fn downmix_planar(planes: &[Vec<f32>], out: &mut Vec<f32>) {
    let frames = planes.iter().map(Vec::len).min().unwrap_or(0);
    for i in 0..frames {
        let sum: f32 = planes.iter().map(|p| p[i]).sum();
        out.push(sum / planes.len() as f32);
    }
}

fn get_property<T: Copy>(
    object: ffi::AudioObjectID,
    selector: u32,
    init: T,
) -> Result<T, CaptureError> {
    let address = ffi::AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: ffi::kAudioObjectPropertyScopeGlobal,
        mElement: ffi::kAudioObjectPropertyElementMain,
    };
    let mut value = init;
    let mut size = std::mem::size_of::<T>() as u32;
    let status = unsafe {
        ffi::AudioObjectGetPropertyData(
            object,
            &address,
            0,
            std::ptr::null(),
            &mut size,
            &mut value as *mut T as *mut c_void,
        )
    };
    if status != 0 {
        return Err(unavailable(format!(
            "AudioObjectGetPropertyData({}) failed: {}",
            status_desc(selector as i32),
            status_desc(status)
        )));
    }
    Ok(value)
}

fn get_string_property(
    object: ffi::AudioObjectID,
    selector: u32,
) -> Result<CFString, CaptureError> {
    let raw: CFStringRef = get_property(object, selector, std::ptr::null())?;
    if raw.is_null() {
        return Err(unavailable("Core Audio returned a null string property"));
    }
    // Property data CFTypes follow the create rule: the caller owns them.
    Ok(unsafe { CFString::wrap_under_create_rule(raw) })
}

/// Builds `[[CATapDescription alloc] initMonoGlobalTapButExcludeProcesses:@[]]`
/// — a private mono mixdown of all system audio. Mono halves downstream work
/// and Whisper wants mono anyway. Caller must `release` the returned object.
fn new_global_tap_description() -> Result<*mut c_void, CaptureError> {
    unsafe {
        let class = ffi::objc_getClass(c"CATapDescription".as_ptr());
        if class.is_null() {
            return Err(unavailable(
                "CATapDescription unavailable (Core Audio process taps need macOS 14.4+)",
            ));
        }
        let alloc = ffi::send0(class, ffi::sel(c"alloc"));
        if alloc.is_null() {
            return Err(unavailable("CATapDescription alloc returned nil"));
        }
        // Toll-free bridged empty NSArray: exclude nothing = tap everything.
        let excluded: CFArray<CFType> = CFArray::from_CFTypes(&[]);
        let desc = ffi::send1(
            alloc,
            ffi::sel(c"initMonoGlobalTapButExcludeProcesses:"),
            excluded.as_concrete_TypeRef() as *mut c_void,
        );
        if desc.is_null() {
            return Err(unavailable("CATapDescription init returned nil"));
        }
        let name = CFString::new("Savi system audio tap");
        ffi::send1_void(
            desc,
            ffi::sel(c"setName:"),
            name.as_concrete_TypeRef() as *mut c_void,
        );
        // Private taps are invisible to other audio clients. Tolerate either
        // setter spelling; a non-private tap still works if both miss.
        for setter in [ffi::sel(c"setPrivate:"), ffi::sel(c"setIsPrivate:")] {
            if ffi::responds_to(desc, setter) {
                ffi::send_bool_void(desc, setter, true);
                break;
            }
        }
        Ok(desc)
    }
}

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
    let mut ids = vec![ffi::kAudioObjectUnknown; (size as usize) / std::mem::size_of::<ffi::AudioObjectID>()];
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

/// Process objects whose bundle id prefix-matches `prefixes`, sorted by
/// object id so snapshots compare with `==` across rescans.
fn discover_matching_processes(
    prefixes: &[&str],
) -> Result<(Vec<ffi::AudioObjectID>, Vec<String>), CaptureError> {
    let mut matched: Vec<(ffi::AudioObjectID, String)> = list_process_objects()?
        .into_iter()
        .filter_map(|id| process_bundle_id(id).map(|bundle| (id, bundle)))
        .filter(|(_, bundle)| super::matches_browser_bundle(bundle, prefixes))
        .collect();
    matched.sort_by_key(|(id, _)| *id);
    Ok(matched.into_iter().unzip())
}

/// Builds `[[CATapDescription alloc] initMonoMixdownOfProcesses:@[...]]` — a
/// private mono mixdown of ONLY the given process objects (SV-18: the browser
/// family), so other apps' audio never enters the capture path. Caller must
/// `release` the returned object.
fn new_process_tap_description(
    processes: &[ffi::AudioObjectID],
) -> Result<*mut c_void, CaptureError> {
    unsafe {
        let class = ffi::objc_getClass(c"CATapDescription".as_ptr());
        if class.is_null() {
            return Err(unavailable(
                "CATapDescription unavailable (Core Audio process taps need macOS 14.4+)",
            ));
        }
        let alloc = ffi::send0(class, ffi::sel(c"alloc"));
        if alloc.is_null() {
            return Err(unavailable("CATapDescription alloc returned nil"));
        }
        // Toll-free bridged NSArray<NSNumber*> of process object ids.
        let numbers: Vec<CFNumber> = processes.iter().map(|id| CFNumber::from(*id as i64)).collect();
        let included = CFArray::from_CFTypes(
            &numbers.iter().map(|n| n.as_CFType()).collect::<Vec<_>>(),
        );
        let desc = ffi::send1(
            alloc,
            ffi::sel(c"initMonoMixdownOfProcesses:"),
            included.as_concrete_TypeRef() as *mut c_void,
        );
        if desc.is_null() {
            return Err(unavailable("CATapDescription init returned nil"));
        }
        let name = CFString::new("Savi browser audio tap");
        ffi::send1_void(
            desc,
            ffi::sel(c"setName:"),
            name.as_concrete_TypeRef() as *mut c_void,
        );
        for setter in [ffi::sel(c"setPrivate:"), ffi::sel(c"setIsPrivate:")] {
            if ffi::responds_to(desc, setter) {
                ffi::send_bool_void(desc, setter, true);
                break;
            }
        }
        Ok(desc)
    }
}

/// Aggregate-device description. String keys mirror the AudioHardware.h
/// constants (kAudioAggregateDevice…Key / kAudioSubTapUIDKey etc.), which
/// are plain CFStrings we'd otherwise have to look up at runtime.
fn aggregate_description(
    tap_uid: &CFString,
    output_uid: &CFString,
) -> CFDictionary<CFString, CFType> {
    let sub_tap = CFDictionary::from_CFType_pairs(&[
        // kAudioSubTapUIDKey
        (CFString::from_static_string("uid"), tap_uid.as_CFType()),
        // kAudioSubTapDriftCompensationKey
        (
            CFString::from_static_string("drift"),
            CFBoolean::true_value().as_CFType(),
        ),
    ]);
    let sub_device = CFDictionary::from_CFType_pairs(&[
        // kAudioSubDeviceUIDKey
        (CFString::from_static_string("uid"), output_uid.as_CFType()),
    ]);
    CFDictionary::from_CFType_pairs(&[
        // kAudioAggregateDeviceUIDKey — must be unique per instance
        (
            CFString::from_static_string("uid"),
            CFString::new(&format!("savi-tap-agg-{}", uuid::Uuid::new_v4())).as_CFType(),
        ),
        // kAudioAggregateDeviceNameKey
        (
            CFString::from_static_string("name"),
            CFString::from_static_string("Savi system audio capture").as_CFType(),
        ),
        // kAudioAggregateDeviceIsPrivateKey — hidden from other processes
        (
            CFString::from_static_string("private"),
            CFBoolean::true_value().as_CFType(),
        ),
        // kAudioAggregateDeviceIsStackedKey
        (
            CFString::from_static_string("stacked"),
            CFBoolean::false_value().as_CFType(),
        ),
        // kAudioAggregateDeviceTapAutoStartKey
        (
            CFString::from_static_string("tapautostart"),
            CFBoolean::true_value().as_CFType(),
        ),
        // kAudioAggregateDeviceMainSubDeviceKey — the clock source
        (CFString::from_static_string("master"), output_uid.as_CFType()),
        // kAudioAggregateDeviceSubDeviceListKey
        (
            CFString::from_static_string("subdevices"),
            CFArray::from_CFTypes(&[sub_device.as_CFType()]).as_CFType(),
        ),
        // kAudioAggregateDeviceTapListKey
        (
            CFString::from_static_string("taps"),
            CFArray::from_CFTypes(&[sub_tap.as_CFType()]).as_CFType(),
        ),
    ])
}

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
    let buffers = std::slice::from_raw_parts((*input).mBuffers.as_ptr(), n_buffers);

    // NOTE: this allocates on the realtime audio thread. Tolerable for a
    // capture (not playback) path; swap in a preallocated ring buffer if
    // overloads ever show up.
    let mut mono = Vec::new();
    if n_buffers == 1 {
        let buf = &buffers[0];
        if buf.mData.is_null() {
            return 0;
        }
        let samples =
            std::slice::from_raw_parts(buf.mData as *const f32, (buf.mDataByteSize / 4) as usize);
        downmix_interleaved(samples, buf.mNumberChannels.max(1) as usize, &mut mono);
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
            downmix_interleaved(samples, buf.mNumberChannels.max(1) as usize, &mut plane);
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
        unavailable("Core Audio process taps need macOS 14.4+ (symbols not found)")
    })?;

    let mut tap_id = ffi::kAudioObjectUnknown;
    let status = unsafe { create_tap(desc, &mut tap_id) };
    unsafe { ffi::send0_void(desc, ffi::sel(c"release")) };
    if status != 0 || tap_id == ffi::kAudioObjectUnknown {
        return Err(unavailable(format!(
            "AudioHardwareCreateProcessTap failed: {} (system-audio recording permission denied?)",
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
    let output_uid = get_string_property(output_device, ffi::kAudioDevicePropertyDeviceUID)?;

    let agg_desc = aggregate_description(&tap_uid, &output_uid);
    let mut agg_id = ffi::kAudioObjectUnknown;
    let status = unsafe {
        ffi::AudioHardwareCreateAggregateDevice(agg_desc.as_concrete_TypeRef(), &mut agg_id)
    };
    if status != 0 || agg_id == ffi::kAudioObjectUnknown {
        return Err(unavailable(format!(
            "AudioHardwareCreateAggregateDevice failed: {}",
            status_desc(status)
        )));
    }
    let aggregate = AggregateGuard { id: agg_id };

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
    pending: Vec<f32>,
}

impl CoreAudioTapSource {
    pub fn new() -> Self {
        Self {
            running: None,
            pending: Vec::new(),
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
        self.pending.clear();
        self.running = Some(build_running(new_global_tap_description()?)?);
        Ok(())
    }

    fn stop(&mut self) {
        self.running = None;
        self.pending.clear();
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        let running = self.running.as_ref()?;
        while let Ok(buf) = running.rx.try_recv() {
            self.pending.extend_from_slice(&buf);
        }
        // Emit once we hold ~100 ms — same granularity the fake source uses.
        let min_samples = (running.sample_rate_hz as usize / 10).max(1);
        if self.pending.len() < min_samples {
            return None;
        }
        Some(AudioChunk {
            samples: std::mem::take(&mut self.pending),
            sample_rate_hz: running.sample_rate_hz,
            // Global mixdown has no per-app attribution; a per-process tap
            // variant can fill this in later.
            source_app: None,
            captured_at_ms: now_ms(),
        })
    }
}

// ── TapHub integration (single-process taps + enumeration) ────────────────

/// All audio-client processes with a bundle id, as hub handles.
pub(crate) fn enumerate_audio_processes() -> Vec<super::hub::ProcessHandle> {
    list_process_objects()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|id| {
            process_bundle_id(id).map(|bundle_id| super::hub::ProcessHandle { id, bundle_id })
        })
        .collect()
}

/// Hub spawner: an (unstarted) tap over exactly one process object.
pub(crate) fn spawn_single_process_tap(
    handle: &super::hub::ProcessHandle,
) -> Result<Box<dyn CaptureSource>, CaptureError> {
    Ok(Box::new(SingleProcessTap {
        process_id: handle.id,
        bundle_id: handle.bundle_id.clone(),
        running: None,
        pending: Vec::new(),
    }))
}

/// A tap over ONE process object — the hub's split-by-process unit. Same
/// Core Audio plumbing as the mixdown sources ([`build_running`]); the only
/// difference is the one-element process list and per-chunk attribution.
pub(crate) struct SingleProcessTap {
    process_id: ffi::AudioObjectID,
    bundle_id: String,
    running: Option<Running>,
    pending: Vec<f32>,
}

impl CaptureSource for SingleProcessTap {
    fn name(&self) -> &'static str {
        "coreaudio-single-process-tap"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        if self.running.is_some() {
            return Ok(());
        }
        self.pending.clear();
        self.running = Some(build_running(new_process_tap_description(&[self.process_id])?)?);
        Ok(())
    }

    fn stop(&mut self) {
        self.running = None;
        self.pending.clear();
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        let running = self.running.as_ref()?;
        while let Ok(buf) = running.rx.try_recv() {
            self.pending.extend_from_slice(&buf);
        }
        let min_samples = (running.sample_rate_hz as usize / 10).max(1);
        if self.pending.len() < min_samples {
            return None;
        }
        Some(AudioChunk {
            samples: std::mem::take(&mut self.pending),
            sample_rate_hz: running.sample_rate_hz,
            source_app: Some(self.bundle_id.clone()),
            captured_at_ms: now_ms(),
        })
    }
}

/// Rescan cadence for the matched-process set. Chromium's audio-service
/// helper is born on first audio and gets a NEW process object on respawn,
/// so the set must be re-checked while recording.
const RESCAN_INTERVAL: std::time::Duration = std::time::Duration::from_secs(3);

/// Browser-only audio capture (SV-18): a per-process Core Audio tap over the
/// process objects whose bundle id matches a browser family. Unlike the
/// global mixdown, other apps' audio never enters the capture path — which is
/// also the privacy-correct behaviour for recorded episodes.
///
/// `start()` arms the source even when no browser process exists yet (the
/// audio helper appears on first sound); `poll_chunk` re-enumerates every
/// [`RESCAN_INTERVAL`] and (re)builds the tap when the matched set changes.
pub struct ProcessTapSource {
    prefixes: &'static [&'static str],
    armed: bool,
    running: Option<Running>,
    tapped: Vec<ffi::AudioObjectID>,
    tapped_bundles: Vec<String>,
    pending: Vec<f32>,
    last_scan: std::time::Instant,
}

impl ProcessTapSource {
    /// Tap the browser family selected by the extension's `browser` hint
    /// (all known browsers when absent/unknown).
    pub fn browsers(hint: Option<&str>) -> Self {
        Self {
            prefixes: super::browser_prefixes(hint),
            armed: false,
            running: None,
            tapped: Vec::new(),
            tapped_bundles: Vec::new(),
            pending: Vec::new(),
            last_scan: std::time::Instant::now(),
        }
    }

    /// The bundle ids currently under the tap, for `AudioChunk::source_app`.
    fn source_app(&self) -> Option<String> {
        if self.tapped_bundles.is_empty() {
            None
        } else {
            Some(self.tapped_bundles.join(","))
        }
    }

    /// Re-enumerate and (re)build the tap when the matched set changed — or
    /// when a previous build failed and left us without a running tap.
    fn attach_current(&mut self) -> Result<(), CaptureError> {
        let (ids, bundles) = discover_matching_processes(self.prefixes)?;
        let unchanged = ids == self.tapped && self.running.is_some() == !ids.is_empty();
        if unchanged {
            return Ok(());
        }
        // Tear down first: two live taps on the same processes would double
        // the audio, and the old aggregate holds the old process set.
        self.running = None;
        self.tapped = ids;
        self.tapped_bundles = bundles;
        if self.tapped.is_empty() {
            return Ok(()); // browser gone (or not yet an audio client) — stay armed
        }
        self.running = Some(build_running(new_process_tap_description(&self.tapped)?)?);
        Ok(())
    }
}

impl CaptureSource for ProcessTapSource {
    fn name(&self) -> &'static str {
        "coreaudio-process-tap"
    }

    fn start(&mut self) -> Result<(), CaptureError> {
        if self.armed {
            return Ok(());
        }
        // Fail fast where taps can't exist at all (macOS < 14.4); everything
        // else (no browser yet) defers to the rescan loop.
        ffi::tap_fns().ok_or_else(|| {
            unavailable("Core Audio process taps need macOS 14.4+ (symbols not found)")
        })?;
        self.pending.clear();
        self.armed = true;
        self.last_scan = std::time::Instant::now();
        // A browser already registered with the HAL attaches immediately — and
        // surfaces permission denial right at capture start, where the caller
        // can report it. An empty match is NOT an error (see rescan loop).
        self.attach_current()
    }

    fn stop(&mut self) {
        self.armed = false;
        self.running = None;
        self.tapped.clear();
        self.tapped_bundles.clear();
        self.pending.clear();
    }

    fn poll_chunk(&mut self) -> Option<AudioChunk> {
        if !self.armed {
            return None;
        }
        if self.last_scan.elapsed() >= RESCAN_INTERVAL {
            self.last_scan = std::time::Instant::now();
            // Transient rebuild failures keep the source armed; the next scan
            // retries. Samples during the gap are lost, matching the accepted
            // <100 ms rebuild window.
            if let Err(e) = self.attach_current() {
                eprintln!("savi: browser tap rescan failed: {e}");
            }
        }
        let running = self.running.as_ref()?;
        while let Ok(buf) = running.rx.try_recv() {
            self.pending.extend_from_slice(&buf);
        }
        let min_samples = (running.sample_rate_hz as usize / 10).max(1);
        if self.pending.len() < min_samples {
            return None;
        }
        Some(AudioChunk {
            samples: std::mem::take(&mut self.pending),
            sample_rate_hz: running.sample_rate_hz,
            source_app: self.source_app(),
            captured_at_ms: now_ms(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_is_send() {
        fn assert_send<T: Send>() {}
        assert_send::<CoreAudioTapSource>();
        assert_send::<ProcessTapSource>();
    }

    #[test]
    fn process_source_lifecycle_without_start_yields_nothing() {
        let mut src = ProcessTapSource::browsers(Some("chrome"));
        assert_eq!(src.name(), "coreaudio-process-tap");
        assert!(src.poll_chunk().is_none());
        src.stop(); // idempotent before start
        assert!(src.poll_chunk().is_none());
        assert_eq!(src.source_app(), None);
    }

    /// Live end-to-end check: needs the system-audio permission AND a browser
    /// (e.g. Chrome) playing audio. Run manually:
    /// `cargo test -p savi-daemon live_process_tap -- --ignored --nocapture`
    #[test]
    #[ignore = "needs system-audio permission + a browser playing audio; run manually"]
    fn live_process_tap_captures_browser_chunks() {
        let mut src = ProcessTapSource::browsers(None);
        src.start().expect("start browser process tap");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut total_samples = 0usize;
        let mut source_app = None;
        while std::time::Instant::now() < deadline {
            if let Some(chunk) = src.poll_chunk() {
                total_samples += chunk.samples.len();
                source_app = chunk.source_app.or(source_app);
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        src.stop();
        println!("captured {total_samples} samples from {source_app:?}");
        assert!(total_samples > 0, "no browser audio captured — is a browser playing?");
    }

    #[test]
    fn downmix_interleaved_stereo_averages_frames() {
        let mut out = Vec::new();
        downmix_interleaved(&[1.0, 0.0, 0.5, 0.5, -1.0, 1.0], 2, &mut out);
        assert_eq!(out, vec![0.5, 0.5, 0.0]);
    }

    #[test]
    fn downmix_interleaved_mono_passes_through() {
        let mut out = Vec::new();
        downmix_interleaved(&[0.1, 0.2, 0.3], 1, &mut out);
        assert_eq!(out, vec![0.1, 0.2, 0.3]);
    }

    #[test]
    fn downmix_interleaved_zero_channels_treated_as_mono() {
        let mut out = Vec::new();
        downmix_interleaved(&[0.25, 0.75], 0, &mut out);
        assert_eq!(out, vec![0.25, 0.75]);
    }

    #[test]
    fn downmix_planar_averages_and_truncates_to_shortest() {
        let mut out = Vec::new();
        downmix_planar(&[vec![1.0, 1.0, 1.0], vec![0.0, 0.5]], &mut out);
        assert_eq!(out, vec![0.5, 0.75]);
    }

    #[test]
    fn downmix_planar_empty_input_is_empty() {
        let mut out = Vec::new();
        downmix_planar(&[], &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn status_desc_renders_fourcc_when_printable() {
        let nope = ffi::fourcc(b"nope") as i32;
        assert_eq!(status_desc(nope), format!("{nope} ('nope')"));
        assert_eq!(status_desc(-50), "-50");
        assert_eq!(status_desc(0), "0");
    }

    #[test]
    fn lifecycle_without_start_yields_nothing() {
        let mut src = CoreAudioTapSource::new();
        assert_eq!(src.name(), "coreaudio-tap");
        assert!(src.poll_chunk().is_none());
        assert_eq!(src.dropped_buffers(), 0);
        src.stop(); // idempotent, no-op when never started
        assert!(src.poll_chunk().is_none());
    }

    /// Live end-to-end check. Needs the system-audio recording permission
    /// and an output device; run manually:
    /// `cargo test -p savi-core live_tap -- --ignored --nocapture`
    #[test]
    #[ignore = "needs system-audio recording permission; run manually"]
    fn live_tap_captures_chunks() {
        let mut src = CoreAudioTapSource::new();
        src.start().expect("start core audio tap");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut total_samples = 0usize;
        let mut rate = 0u32;
        while std::time::Instant::now() < deadline {
            if let Some(chunk) = src.poll_chunk() {
                total_samples += chunk.samples.len();
                rate = chunk.sample_rate_hz;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        src.stop();
        // The tap delivers buffers (zeros when silent) whenever IO runs, so
        // this passes without audio playing — it verifies the full plumbing.
        assert!(rate > 0, "no chunks were delivered");
        assert!(
            total_samples > rate as usize,
            "expected >1s of samples, got {total_samples} at {rate} Hz"
        );
    }
}
