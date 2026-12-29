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

mod activation;
mod capture;
mod format;
mod processes;

use activation::activate_process_loopback_client;
pub use capture::WasapiLoopbackSource;
use capture::START_TIMEOUT;
pub(crate) use capture::{spawn_single_process_tap, SingleProcessLoopback};
use format::{
    classify_format, wave_format, StreamFormat, PROCESS_LOOPBACK_FORMATS,
    SUBTYPE_IEEE_FLOAT, WAVE_FORMAT_EXTENSIBLE, WAVE_FORMAT_IEEE_FLOAT,
    WAVE_FORMAT_PCM,
};
pub(crate) use processes::enumerate_audio_processes;
use processes::{is_ordinary_idle, ProcessTable};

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

#[cfg(test)]
mod tests;
