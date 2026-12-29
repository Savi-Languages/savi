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
pub const kAudioDevicePropertyNominalSampleRate: u32 = fourcc(b"nsrt");
pub const kAudioDevicePropertyDeviceUID: u32 = fourcc(b"uid ");
pub const kAudioTapPropertyUID: u32 = fourcc(b"tuid");
pub const kAudioTapPropertyFormat: u32 = fourcc(b"tfmt");
// Process objects (macOS 14.0+): every audio-client process the HAL knows.
pub const kAudioHardwarePropertyProcessObjectList: u32 = fourcc(b"prs#");
pub const kAudioProcessPropertyBundleID: u32 = fourcc(b"pbid");
pub const kAudioProcessPropertyPID: u32 = fourcc(b"ppid");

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
    pub fn AudioHardwareDestroyAggregateDevice(
        inDeviceID: AudioObjectID,
    ) -> OSStatus;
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
    pub fn AudioDeviceStart(
        inDevice: AudioObjectID,
        inProcID: AudioDeviceIOProcID,
    ) -> OSStatus;
    pub fn AudioDeviceStop(
        inDevice: AudioObjectID,
        inProcID: AudioDeviceIOProcID,
    ) -> OSStatus;
}

pub type CreateProcessTapFn = unsafe extern "C" fn(
    *mut c_void, /* CATapDescription* */
    *mut AudioObjectID,
) -> OSStatus;
pub type DestroyProcessTapFn = unsafe extern "C" fn(AudioObjectID) -> OSStatus;

/// `responsibility_get_pid_responsible_for_pid` — the call that maps an
/// XPC helper back to the app that owns it. Private (libsystem), so it is
/// resolved at runtime like the tap entry points below and every caller
/// must cope with `None`.
pub type ResponsibleForFn = unsafe extern "C" fn(libc::pid_t) -> libc::pid_t;

pub fn responsible_for_fn() -> Option<ResponsibleForFn> {
    unsafe {
        let f = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"responsibility_get_pid_responsible_for_pid".as_ptr(),
        );
        if f.is_null() {
            return None;
        }
        Some(std::mem::transmute::<*mut c_void, ResponsibleForFn>(f))
    }
}

/// `AudioHardwareCreateProcessTap`/`DestroyProcessTap` exist only on
/// macOS 14.4+. Resolving them at runtime keeps the binary loadable on
/// older systems (a strong link would abort at launch under dyld).
pub fn tap_fns() -> Option<(CreateProcessTapFn, DestroyProcessTapFn)> {
    unsafe {
        let create = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"AudioHardwareCreateProcessTap".as_ptr(),
        );
        let destroy = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"AudioHardwareDestroyProcessTap".as_ptr(),
        );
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

pub unsafe fn send1(
    obj: *mut c_void,
    sel: *const c_void,
    a: *mut c_void,
) -> *mut c_void {
    let f: unsafe extern "C" fn(
        *mut c_void,
        *const c_void,
        *mut c_void,
    ) -> *mut c_void =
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
    let f: unsafe extern "C" fn(
        *mut c_void,
        *const c_void,
        *const c_void,
    ) -> i8 = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
    f(obj, sel(c"respondsToSelector:"), candidate) != 0
}
