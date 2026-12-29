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

mod capture;
mod descriptions;
mod process_objects;
mod properties;

pub use capture::CoreAudioTapSource;
pub(crate) use capture::{spawn_single_process_tap, SingleProcessTap};
use descriptions::{
    aggregate_description, new_global_tap_description,
    new_process_tap_description,
};
use process_objects::responsible_pid;
pub(crate) use process_objects::{
    enumerate_audio_processes, own_responsible_pid,
};
use properties::{get_property, get_string_property, status_desc};

use std::ffi::c_void;

use std::sync::atomic::{AtomicU64, Ordering};

use std::sync::mpsc::{Receiver, SyncSender, TrySendError};

use core_foundation::array::CFArray;

use core_foundation::base::{CFType, TCFType};

use core_foundation::boolean::CFBoolean;

use core_foundation::dictionary::CFDictionary;

use core_foundation::number::CFNumber;

use core_foundation::string::{CFString, CFStringRef};

use super::{
    downmix_interleaved, downmix_planar, AudioChunk, CaptureError,
    CaptureSource, ChunkAssembler, ProcessOwner,
};

mod ffi;

fn unavailable(msg: impl Into<String>) -> CaptureError {
    CaptureError::Unavailable(msg.into())
}

#[cfg(test)]
mod tests;
