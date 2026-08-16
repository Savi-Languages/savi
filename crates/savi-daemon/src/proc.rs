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

/// A `Command` for an external tool, configured not to pop a console window.
pub(crate) fn tool(program: &str) -> std::process::Command {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_builds_a_command_for_the_named_program() {
        let command = tool("ffmpeg");
        assert_eq!(command.get_program(), "ffmpeg");
        assert_eq!(command.get_args().count(), 0, "no args are added for us");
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
}
