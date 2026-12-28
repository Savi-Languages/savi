//! One constructor for every external tool the daemon shells out to
//! (`ffmpeg`, `ffprobe`, `yt-dlp`).
//!
//! It exists for one Windows-only reason. The shipped app is a GUI process
//! (`windows_subsystem = "windows"` in the shell's `main.rs`), which means it
//! owns no console — so when it starts a CONSOLE program, Windows allocates
//! one, and a black window flashes on screen for as long as the child runs.
//! Condensing an episode runs ffmpeg several times, a YouTube import runs
//! yt-dlp and then ffmpeg again, and the silence watcher probes periodically:
//! unmitigated, ordinary use strobes the screen, and one of those flashes can
//! steal focus mid-sentence.
//!
//! `CREATE_NO_WINDOW` is the documented fix. There is no macOS or Linux
//! equivalent and none is needed — a POSIX child inherits stdio and draws
//! nothing — so everywhere else this is `Command::new` with a comment
//! attached. Routing every spawn through here is what keeps it that way: a
//! `Command::new("ffmpeg")` added later would silently reintroduce the flash
//! on Windows only, which is exactly the class of bug nobody catches on a Mac.

/// Where the app keeps the tools it ships with itself.
///
/// The shipped desktop app bundles ffmpeg/ffprobe rather than hoping the user
/// has them: a machine without ffprobe records audio perfectly and then throws
/// every segment away, because measuring a segment is what proves it is
/// readable — "could not measure segment s0: program not found" is the whole
/// distance between a finished episode and a subtitles-only one.
///
/// The shell sets this to its sidecar directory at startup. It is an env var
/// rather than a Tauri call because `savi-daemon` must not depend on Tauri
/// (it also runs headless), and because it gives a developer a one-variable
/// override without touching the bundle.
pub const TOOLS_DIR_ENV: &str = "SAVI_TOOLS_DIR";

/// Resolve `program` to the bundled copy if there is one, else leave it for
/// PATH to answer.
///
/// Bundled WINS over PATH deliberately: the version we ship is the version we
/// tested the stitch/condense pipeline against, and a user's older ffmpeg on
/// PATH silently changing the output is worse than not finding one at all.
/// Falling back to the bare name keeps `brew install ffmpeg` working for a
/// developer running the daemon outside the bundle.
pub(crate) fn resolve(
    program: &str,
    tools_dir: Option<&std::path::Path>,
) -> std::ffi::OsString {
    let Some(dir) = tools_dir else {
        return program.into();
    };
    let exe = if cfg!(windows) {
        format!("{program}.exe")
    } else {
        program.to_string()
    };
    let candidate = dir.join(exe);
    if candidate.is_file() {
        candidate.into_os_string()
    } else {
        program.into()
    }
}

/// A `Command` for an external tool, configured not to pop a console window.
pub(crate) fn tool(program: &str) -> std::process::Command {
    let tools_dir =
        std::env::var_os(TOOLS_DIR_ENV).map(std::path::PathBuf::from);
    let resolved = resolve(program, tools_dir.as_deref());
    tool_path(resolved)
}

/// As [`tool`], but for an already-resolved executable path.
///
/// Reading's isolated Python environment is selected per account and cannot
/// be represented by the bare tool-name resolver above. It still needs the
/// same Windows no-console configuration as every bundled executable.
pub(crate) fn tool_path(
    program: impl AsRef<std::ffi::OsStr>,
) -> std::process::Command {
    // `mut` is load-bearing on Windows only; everywhere else this returns the
    // command untouched, which is the entire point of the abstraction.
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut command = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        /// `CREATE_NO_WINDOW` (processthreadsapi.h): the child runs without a
        /// console of its own. Named here rather than imported so this module
        /// does not drag a `windows`-crate dependency into every build.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

// stable-ts invokes ffmpeg by name inside Python. Finder does not
// inherit the user's shell PATH, even with a working bundled sidecar.
pub(crate) fn alignment_worker(
    python: impl AsRef<std::ffi::OsStr>,
) -> Option<std::process::Command> {
    let tools = std::env::var_os(TOOLS_DIR_ENV).map(std::path::PathBuf::from);
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    // A standalone LaunchAgent may have only /usr/bin and /bin.
    let fallback: &[&str] = if cfg!(target_os = "macos") {
        &["/opt/homebrew/bin", "/usr/local/bin"]
    } else {
        &[]
    };
    let path = alignment_path(tools.as_deref(), &inherited, fallback)?;
    let mut worker = tool_path(python);
    worker.env("PATH", path);
    Some(worker)
}

fn alignment_path(
    tools: Option<&std::path::Path>,
    inherited: &std::ffi::OsStr,
    fallback: &[&str],
) -> Option<std::ffi::OsString> {
    use std::env::{join_paths, split_paths};
    let dirs: Vec<_> = tools
        .map(std::path::PathBuf::from)
        .into_iter()
        .chain(split_paths(inherited))
        .chain(fallback.iter().map(std::path::PathBuf::from))
        .filter(|dir| !dir.as_os_str().is_empty())
        .collect();
    let ffmpeg = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let available = dirs.iter().any(|dir| {
        let file = dir.join(ffmpeg);
        if !file.is_file() {
            return false;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            return file
                .metadata()
                .is_ok_and(|m| m.permissions().mode() & 0o111 != 0);
        }
        #[cfg(not(unix))]
        true
    });
    if !available {
        return None;
    }
    join_paths(dirs).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn alignment_worker_finds_fallback_with_minimal_path() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let exe = root.path().join("ffmpeg");
        std::fs::write(&exe, b"#!/bin/sh\nprintf 'worker-ok'\n").unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700))
            .unwrap();
        let brew = [root.path().to_str().unwrap()];
        let path = alignment_path(None, "/missing".as_ref(), &brew).unwrap();
        let output = tool_path("/bin/sh")
            .env("PATH", path)
            .args(["-c", "ffmpeg"])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"worker-ok");
    }

    #[test]
    fn alignment_finds_bundled_or_inherited_ffmpeg() {
        let root = tempfile::tempdir().unwrap();
        let sidecars = root.path().join("sidecar tools");
        let minimal = root.path().join("bin");
        std::fs::create_dir(&sidecars).unwrap();
        let inherited = minimal.as_os_str();
        assert!(alignment_path(Some(&sidecars), inherited, &[]).is_none());
        let name = if cfg!(windows) {
            "ffmpeg.exe"
        } else {
            "ffmpeg"
        };
        let exe = sidecars.join(name);
        std::fs::write(&exe, b"fixture").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert!(alignment_path(Some(&sidecars), inherited, &[]).is_none());
            let mode = std::fs::Permissions::from_mode(0o700);
            std::fs::set_permissions(&exe, mode).unwrap();
        }
        let path = alignment_path(Some(&sidecars), inherited, &[]).unwrap();
        let dirs: Vec<_> = std::env::split_paths(&path).collect();
        assert_eq!(dirs, vec![sidecars.clone(), minimal]);
        assert!(alignment_path(None, sidecars.as_os_str(), &[]).is_some());
    }

    #[test]
    fn tool_builds_a_command_for_the_named_program() {
        let command = tool("ffmpeg");
        assert_eq!(command.get_program(), "ffmpeg");
        assert_eq!(command.get_args().count(), 0, "no args are added for us");
    }

    #[test]
    fn tool_path_preserves_an_explicit_executable_path() {
        let command = tool_path(std::path::Path::new("some runtime/python"));
        assert_eq!(command.get_program(), "some runtime/python");
    }

    /// The whole point of the module: a tool spawned through it still runs.
    /// `--help` because every tool we shell out to has one and none of them
    /// need input.
    #[test]
    fn a_command_from_here_actually_executes() {
        // `cmd` on Windows, `sh` elsewhere — something guaranteed present.
        let (program, args): (&str, &[&str]) = if cfg!(target_os = "windows") {
            ("cmd", &["/C", "exit 0"])
        } else {
            ("sh", &["-c", "exit 0"])
        };
        let status = tool(program).args(args).status().expect("spawn");
        assert!(status.success());
    }

    /// No bundle (a developer running the daemon straight from cargo) means
    /// the bare name, so PATH answers exactly as it always did.
    #[test]
    fn without_a_tools_dir_the_bare_name_is_used() {
        assert_eq!(resolve("ffmpeg", None), std::ffi::OsString::from("ffmpeg"));
    }

    /// The shipped app must run the ffmpeg it was tested against, not whatever
    /// version happens to be on the user's PATH.
    #[test]
    fn a_bundled_tool_wins_over_path() {
        let dir = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) {
            "ffprobe.exe"
        } else {
            "ffprobe"
        };
        let bundled = dir.path().join(name);
        std::fs::write(&bundled, b"#!/bin/sh\n").unwrap();

        assert_eq!(
            resolve("ffprobe", Some(dir.path())),
            bundled.into_os_string()
        );
    }

    /// A tools dir that does not hold this particular tool falls back rather
    /// than handing Command a path that cannot exist: a half-populated bundle
    /// should still find a working ffmpeg on PATH.
    #[test]
    fn a_missing_tool_falls_back_to_path() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            resolve("yt-dlp", Some(dir.path())),
            std::ffi::OsString::from("yt-dlp")
        );
    }

    /// A directory named where the binary should be is not a binary.
    #[test]
    fn a_directory_is_not_mistaken_for_the_tool() {
        let dir = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) {
            "ffmpeg.exe"
        } else {
            "ffmpeg"
        };
        std::fs::create_dir(dir.path().join(name)).unwrap();
        assert_eq!(
            resolve("ffmpeg", Some(dir.path())),
            std::ffi::OsString::from("ffmpeg")
        );
    }
}
