use model_file::Binary;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[path = "model_file.rs"]
mod model_file;

// Published LFS pointer for ggerganov/whisper.cpp, ggml-small.bin.
// An upstream revision needs review before a different binary can load.
const SMALL: Binary = Binary {
    bytes: 487_601_967,
    sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
};

#[derive(Debug, Copy, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum State {
    Unsupported,
    MissingCustom,
    External,
    Installed,
    Missing,
    NoSpace,
    UnknownSpace,
    Installing,
    Cancelling,
    Restart,
    Invalid,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    state: State,
    bytes: u64,
    free_bytes: Option<u64>,
    install_id: Option<String>,
}

#[derive(PartialEq, Eq, Copy, Clone)]
enum Mode {
    Idle,
    Installing,
    Cancelling,
    Listening,
    Removed,
}

pub(crate) struct AmbientModel {
    path: PathBuf,
    managed: bool,
    supported: bool,
    binary: Binary,
    mode: Mutex<Mode>,
    loaded: std::sync::OnceLock<()>,
}

impl AmbientModel {
    pub(crate) fn new(data: &Path, custom: Option<PathBuf>) -> Self {
        let models = data.join("models");
        let legacy = models.join("ggml-small.bin");
        let existing = custom.or_else(|| legacy.exists().then_some(legacy));
        Self {
            managed: existing.is_none(),
            path: existing.unwrap_or_else(|| models.join("savi-small-v1.bin")),
            supported: cfg!(all(
                any(target_os = "macos", windows),
                any(target_arch = "aarch64", target_arch = "x86_64")
            )),
            binary: SMALL,
            mode: Mutex::new(Mode::Idle),
            loaded: std::sync::OnceLock::new(),
        }
    }

    #[cfg(test)]
    fn path(&self) -> PathBuf {
        self.path.clone()
    }

    fn mode(&self) -> std::sync::MutexGuard<'_, Mode> {
        self.mode.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn state(&self, mode: Mode, space: Option<u64>) -> State {
        if !self.supported {
            return State::Unsupported;
        }
        match mode {
            Mode::Installing => return State::Installing,
            Mode::Cancelling => return State::Cancelling,
            Mode::Removed => return State::Restart,
            _ => {}
        }
        if !self.managed {
            return if self.path.is_file() {
                State::External
            } else {
                State::MissingCustom
            };
        }
        match self.path.symlink_metadata() {
            Ok(m)
                if m.is_file()
                    && m.len() == self.binary.bytes
                    && model_file::install_id(&self.path).is_some() =>
            {
                State::Installed
            }
            Err(e)
                if e.kind() == io::ErrorKind::NotFound
                    && self
                        .path
                        .with_extension("install")
                        .symlink_metadata()
                        .is_ok() =>
            {
                State::Invalid
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => match space {
                None => State::UnknownSpace,
                Some(n) if n < self.binary.bytes => State::NoSpace,
                Some(_) => State::Missing,
            },
            _ => State::Invalid,
        }
    }

    pub(crate) fn snapshot(&self) -> Snapshot {
        let free_bytes = self.path.parent().and_then(free_space);
        let mode = self.mode();
        let state = self.state(*mode, free_bytes);
        Snapshot {
            bytes: self.binary.bytes,
            free_bytes,
            state,
            install_id: if state == State::Installed {
                model_file::install_id(&self.path)
            } else {
                None
            },
        }
    }

    #[cfg(test)]
    fn listen(
        &self,
        enabled: bool,
        set_tap: impl FnOnce(bool),
    ) -> Result<(), &'static str> {
        let id = self.snapshot().install_id;
        self.set_listening(enabled, id.as_deref(), |_| true, set_tap)
    }

    // Listening is independent of installing. Serialize changes with removal
    // so even a stale webview cannot reactivate a still-resident engine.
    pub(crate) fn set_listening(
        &self,
        enabled: bool,
        install_id: Option<&str>,
        load: impl FnOnce(&Path) -> bool,
        set_tap: impl FnOnce(bool),
    ) -> Result<(), &'static str> {
        let mut mode = self.mode();
        if enabled {
            if !matches!(
                self.state(*mode, None),
                State::External | State::Installed
            ) {
                return Err("Speech model unavailable");
            }
            if self.managed
                && (install_id.is_none()
                    || model_file::install_id(&self.path).as_deref()
                        != install_id
                    || !self.binary.matches(&self.path))
            {
                return Err("Speech model changed");
            }
            if self.loaded.get().is_none() {
                if !load(&self.path) {
                    return Err("Speech model could not be loaded");
                }
                let _ = self.loaded.set(());
            }
            *mode = Mode::Listening;
        } else if *mode == Mode::Listening {
            *mode = Mode::Idle;
        }
        set_tap(enabled);
        Ok(())
    }

    pub(crate) fn begin(&self) -> Result<(), &'static str> {
        if !self.managed || !self.supported {
            return Err("Installation unavailable");
        }
        let parent = self.path.parent().ok_or("No model directory")?;
        std::fs::create_dir_all(parent).map_err(|_| "No model directory")?;
        self.reserve(free_space(parent))
    }

    fn reserve(&self, space: Option<u64>) -> Result<(), &'static str> {
        let mut mode = self.mode();
        if *mode != Mode::Idle || self.state(*mode, space) != State::Missing {
            return Err("Model cannot be installed");
        }
        *mode = Mode::Installing;
        Ok(())
    }

    pub(crate) fn cancel(&self) {
        let mut mode = self.mode();
        if *mode == Mode::Installing {
            *mode = Mode::Cancelling;
        }
    }

    pub(crate) fn transfer<R: Read>(
        &self,
        fetch: impl FnOnce() -> io::Result<R>,
    ) -> Result<(), &'static str> {
        let cancelled = || *self.mode() != Mode::Installing;
        let staged = if cancelled() {
            Err(io::Error::from(io::ErrorKind::Interrupted))
        } else {
            fetch().and_then(|r| self.binary.stage(&self.path, r, cancelled))
        };
        // The last check and publication share the cancellation lock. Even
        // a cancellation during sync_all must win before publication.
        let mut mode = self.mode();
        if *mode == Mode::Cancelling {
            *mode = Mode::Idle;
            return Ok(());
        }
        if *mode != Mode::Installing {
            return Err("No pending installation");
        }
        *mode = Mode::Idle;
        let file = staged.map_err(|_| "Transfer or verification failed")?;
        model_file::install(file, &self.path).map_err(|_| "Install failed")
    }

    pub(crate) fn remove(&self) -> Result<(), &'static str> {
        let mut mode = self.mode();
        if *mode != Mode::Idle || self.state(*mode, None) != State::Installed {
            return Err("Stop listening before removing the managed model");
        }
        if !self.binary.matches(&self.path) {
            return Err("Speech model changed");
        }
        std::fs::remove_file(&self.path).map_err(|_| "Removal failed")?;
        // The daemon loads a model once. Deleting the file does not unload
        // it. Keep the tap off until the application has fully restarted.
        *mode = Mode::Removed;
        std::fs::remove_file(self.path.with_extension("install"))
            .map_err(|_| "Removal incomplete")
    }
}

fn free_space(path: &Path) -> Option<u64> {
    let existing = path.ancestors().find(|p| p.is_dir())?;
    volume_space(existing)
}

#[cfg(windows)]
fn volume_space(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null_mut;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut available = 0;
    // SAFETY: name is a live NUL-terminated UTF-16 path. Only the caller's
    // available byte count is requested, with a valid u64 output pointer.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            name.as_ptr(),
            &mut available,
            null_mut(),
            null_mut(),
        )
    };
    (ok != 0).then_some(available)
}

#[cfg(target_os = "macos")]
fn volume_space(path: &Path) -> Option<u64> {
    let fs = rustix::fs::statvfs(path).ok()?;
    fs.f_bavail.checked_mul(fs.f_frsize)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn volume_space(_: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
#[path = "ambient_model_tests.rs"]
mod tests;
