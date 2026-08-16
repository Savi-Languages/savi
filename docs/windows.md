# Windows desktop (SV-35)

The desktop app runs on Windows with the same feature set as macOS. This page
is the difference list: what you need to build it, what the port does
differently and why, and the handful of things that genuinely cannot be the
same.

Nothing here is a separate application. `apps/desktop`, `packages/ui`,
`crates/savi-core` and almost all of `crates/savi-daemon` are shared verbatim;
the platform-specific code is one module (`crates/savi-daemon/src/tap/`) with
one file per OS behind the `CaptureSource` trait, exactly as
[docs/immersion-loop-design.md](immersion-loop-design.md) anticipated.

## Requirements

Both **x64** and **Arm** (Snapdragon X, Surface Pro 11 and friends) are built
and released; the Arm build is a native `aarch64-pc-windows-msvc` binary, not
x64 under emulation. It ships as an `.exe` installer only — the MSI bundler is
WiX v3, which has no Arm support.

| | Minimum | Why |
|---|---|---|
| Windows | 10 version 1809 | WebView2 / Tauri floor |
| Windows (for ambient + capture audio) | 10 build 20348 (or Windows 11) | per-process WASAPI loopback |
| WebView2 runtime | any | bundled installer fetches it (`downloadBootstrapper`) |
| Rust | stable; the host triple is enough (`x86_64-` or `aarch64-pc-windows-msvc`) | |
| Build tools | VS Build Tools, C++ workload — on an Arm PC add the **C++ ARM64 build tools** component | whisper.cpp, rusqlite |
| CMake | 3.x | whisper.cpp |
| `ffmpeg`, `ffprobe`, `yt-dlp` | on `PATH` | condensing, YouTube import (`winget install ffmpeg yt-dlp`) |
| Git for Windows | | ships the `bash` that `pnpm dev:local:*` needs |

```powershell
pnpm install
pnpm build:windows      # target/<host-triple>/release/bundle/{nsis,msi}
pnpm dev:local:desktop  # dev loop, local cloud

# On an Arm PC, skip the MSI — WiX v3 cannot produce an Arm installer:
pnpm build:windows -- --bundles nsis
```

**This has to run on Windows.** `tauri build` targets the machine it runs on,
and there is no cross-compile path worth having: the NSIS and MSI bundlers are
Windows programs, and whisper.cpp wants the native toolchain. `build:windows`
therefore checks the host OS and refuses elsewhere, rather than doing what it
did before that guard existed — quietly handing a Mac user a `.dmg`. If you
have no Windows machine, merge a PR that bumps the version and take the build
from the GitHub Release (see [ci-cd.md](ci-cd.md)).

On an older Windows the app still runs; ambient capture reports itself
unavailable and logs why, which is the same shape as macOS below 14.4.

## What differs, and why

### System-audio capture

`tap::windows` is the Windows half of the seam. Two sources, mirroring the
macOS pair:

| | macOS | Windows |
|---|---|---|
| whole system | global `CATapDescription` | render-endpoint WASAPI loopback |
| one process | `initMonoMixdownOfProcesses:` | `ActivateAudioInterfaceAsync` + `PROCESS_LOOPBACK` |
| who is emitting | `kAudioHardwarePropertyProcessObjectList` | `IAudioSessionManager2` sessions |
| is it ours | responsible process | parent-process chain |
| permission | Screen/Audio Recording (TCC) | none — Windows does not gate loopback |

Everything above that seam — the hub, the focus/ambient switch, chunk
assembly, the downmix, the VAD, Whisper — is the shared code both platforms
run.

**Silence behaves differently.** A Core Audio tap delivers buffers of zeros
while nothing is playing; WASAPI loopback delivers nothing at all. Both reach
the VAD as "no speech", so the pipeline is unaffected, but a manual capture
test on Windows records nothing until something is actually audible. The
`live_loopback_captures_chunks` test says so in its failure message.

### Process identity

macOS names processes with bundle ids (`com.google.Chrome.helper`), Windows
with executable filenames (`chrome.exe`). One allowlist in `tap.rs` carries
both spellings and one matcher serves both platforms — the namespaces cannot
collide, since a bundle id never ends in `.exe`.

This shows up in stored data: an ambient encounter's `source` is
`ambient:com.spotify.client` on macOS and `ambient:spotify.exe` on Windows.
The `engagement.deliberateApps` setting takes whichever spelling matches the
machine.

The `.exe` in each Windows entry is load-bearing. `msedge` as a prefix would
also match `msedgewebview2.exe`, which is a WebView2 host — very possibly
Savi's own — and not a browser anybody watches a film in.

### Our own audio

The reviewer speaks cards aloud, so ambient must not hear Savi and call it
exposure. macOS answers "is this ours?" with the responsible process; Windows
answers it with parentage, because a WebView2 host is a child of the app that
embeds it. Both feed the same `tap::ProcessOwner`, and the webview's
[self-audio hold](daemon-api/post-ambient-self-audio.md) remains the
platform-independent backstop under both.

### Subprocesses do not flash a console

The shipped app is a GUI process, so every console child Windows starts for it
would allocate — and show — a console window. Condensing runs ffmpeg several
times; unmitigated, ordinary use strobes the screen. Every spawn goes through
`crate::proc::tool`, which sets `CREATE_NO_WINDOW` on Windows and is
`Command::new` everywhere else. **Add new tool spawns through it**, or the
flashing comes back on Windows only — which nobody developing on a Mac will
notice.

### Capture-fault alerts

A recording that has stopped (disk full, unwritable library) raises a native
error dialog on both platforms. The accompanying attention request differs:
macOS bounces the dock icon until the app is activated, Windows flashes the
taskbar button — and cannot when Savi is closed to the tray, since there is no
window to flash. The dialog is parentless and appears either way, which is why
it is the primary channel and the bounce/flash is the extra.

### Speech decoding is on the CPU by default

macOS builds enable Metal (`whisper-metal`), which costs an Apple build
nothing because Metal is part of macOS. Windows' equivalent is Vulkan, which
needs the Vulkan SDK installed to *build at all* — enabling it by default
would mean a fresh checkout could not compile. `small` keeps up with speech on
any recent multi-core x86 CPU. To use the GPU:

```powershell
pnpm build:windows -- --features savi-daemon/whisper-vulkan
```

### Dev scripts

`pnpm` runs package.json scripts through `cmd.exe` on Windows, which
understands neither `KEY=value cmd` nor a `.sh` file. Two small Node
launchers bridge that without forking the scripts themselves:

- `scripts/with-env.mjs` — sets env vars, then runs the command.
- `scripts/run-sh.mjs` — finds a `bash` (PATH, then Git for Windows) and runs
  the repo's shell scripts with it. Set `SAVI_BASH` to override.

`dev-local.sh` itself is unchanged apart from its process-tree kill, which now
falls back to `taskkill` where `pkill` does not exist.

## Not portable

- **Safari.** No Safari on Windows, so the `safari` browser hint has no
  Windows spelling. Every other browser family does.
- **Cross-*building* from macOS — at all.** `tauri build` produces a bundle for
  its own machine only, so a Windows build needs Windows (a real one, or the
  CI runner). What *does* work from a Mac is type-checking:
  `cargo check --target x86_64-pc-windows-gnu` covers the whole workspace
  *except* `whisper-rs-sys`, whose bindgen step needs the Windows SDK headers.
  That gap is a limitation of checking from a Mac, not of the port — the crate
  builds normally on Windows with MSVC + CMake. Everything else, the Tauri
  shell included, type-checks cross-target, and that is what verified this port
  before any Windows machine saw it.
- **Signing.** Unsigned builds trip SmartScreen ("More info" → "Run anyway"),
  the counterpart of Gatekeeper's right-click→Open. Authenticode signing is a
  productization task, alongside macOS notarization.
