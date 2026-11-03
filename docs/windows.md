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
| LLVM / `clang-cl` | **Arm only**, 20 or newer | ggml refuses MSVC on Arm; MSVC 14.5x's STL in turn refuses clang below 20 |
| Ninja | **Arm only** | the only generator cmake-rs will hand `clang-cl` to — see below |
| `ffmpeg`, `ffprobe` | **bundled** — `pnpm build:*:desktop` and `pnpm dev:*:desktop` fetch them for you | condensing; see below |
| `yt-dlp` | on `PATH` | YouTube import only (`winget install yt-dlp.yt-dlp`) |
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

### ffmpeg ships inside the Windows bundle

The Windows app carries its own `ffmpeg` and `ffprobe` rather than expecting the
user to have them. Without `ffprobe` nothing looks broken until it is too late:
the capture records every audio segment faithfully, and then `finish_session`
discards all of them, because *measuring* a segment is how the daemon proves it
is readable. What the user sees is a subtitles-only episode and

```
savi: could not measure segment s0: io: program not found — skipping
savi: CAPTURE WARNING [all_segments_lost] — recorded 2 audio segment(s) and kept none
```

[`scripts/fetch-ffmpeg.mjs`](../scripts/fetch-ffmpeg.mjs) downloads them into
`apps/desktop/src-tauri/binaries/` named `<tool>-<target-triple>.exe`, which is
the name `externalBin` in
[`tauri.windows.conf.json`](../apps/desktop/src-tauri/tauri.windows.conf.json)
looks for. Every command that compiles the desktop crate fetches them if they are missing
— `pnpm build:desktop|macos|windows` and `pnpm dev:remote:desktop|dev:local:desktop`,
all through [`scripts/ensure-ffmpeg.mjs`](../scripts/ensure-ffmpeg.mjs) — so a
fresh clone works on the first try either way. `pnpm fetch:ffmpeg` still does it
on demand, and `--force` replaces what is there.

The check is a no-op (~0.2s) once the files exist, which is what makes it safe
in front of a dev command. It has to be there at all because tauri validates
`externalBin` inside its BUILD SCRIPT: a missing sidecar fails every compile of
the desktop crate, `tauri dev` included, with `resource path
\`binaries/ffmpeg-…\` doesn't exist` — a file that has never existed on that
machine, and no mention of the command that creates it.

The web commands deliberately do not fetch: `apps/web` bundles no sidecar, and
a browser dev run has no reason to spend minutes building ffmpeg. They are
~65MB each and gitignored.

Three things worth knowing:

* **They are LGPL builds, and that is a licensing decision, not a preference.**
  LGPL lets a closed-source app ship ffmpeg beside it with far lighter
  obligations than GPL. ffmpeg therefore stays a separate executable invoked as
  a subprocess — never a linked library — and swapping in a `-gpl` build to pick
  up a codec changes what Savi may distribute. The chosen build has the native
  `aac` encoder and `mp4` muxer the condense pipeline needs; the GPL-only
  encoders (x264/x265/xvid) are absent and unused.
* **Bundled beats PATH.** `proc::resolve` prefers the shipped binary, so the app
  runs the ffmpeg its pipeline was tested against rather than whatever version a
  user happens to have. With no bundle it falls back to the bare name, which is
  what keeps `cargo run` and a `brew`/`winget` ffmpeg working for development.
* **macOS bundles one too, but BUILDS it rather than downloading it.** Every
  maintained macOS prebuilt — evermeet, martin-riedl, osxexperts — is configured
  `--enable-gpl` (verified by reading the configure line embedded in the
  binaries), so shipping one would put the GPL's terms on what Savi
  distributes. [`scripts/build-ffmpeg-macos.sh`](../scripts/build-ffmpeg-macos.sh)
  compiles a pinned ffmpeg with `--disable-gpl --disable-nonfree
  --disable-autodetect` instead: no third-party library is linked at all, which
  makes the build both LGPL-clean and reproducible regardless of what Homebrew
  has installed. It refuses to emit a binary whose `config.mak` came out GPL, or
  one missing the `aac` encoder or `mp4` muxer. CI caches it on the build
  script's hash, so changing the pinned version or its flags re-builds rather
  than silently reusing the old binary.

  It deliberately does *not* use `--disable-everything`. Hand-picking the
  component list is how you ship something that builds, installs, and then fails
  on the one demuxer nobody enabled; `--disable-autodetect` already delivers the
  two properties that matter, at a cost of about 13MB.

### Windows on Arm needs a different C toolchain

On x64 the VS C++ workload plus CMake is the whole story. On Arm it is not, and
each of the four things below fails *after* a long compile, in a place that does
not name the real cause. Verified on a Snapdragon/Surface-class machine
(`aarch64-pc-windows-msvc`, VS 2026 / MSVC 14.51, LLVM 22.1.8).

**You do not have to set any of this by hand.** `build:desktop`, `build:windows`
and `dev:*:desktop` run through [`scripts/win-arm-toolchain.mjs`](../scripts/win-arm-toolchain.mjs),
which detects Windows-on-Arm, finds clang-cl and Ninja, and fills in `CC`,
`CXX`, `CMAKE_GENERATOR`, `CFLAGS` and `CXXFLAGS`. It prints one line saying so.
Anything you set yourself is left alone, and a missing piece is a loud error
*before* the build rather than a CMake failure inside it. Everywhere other than
Windows-on-Arm it does nothing at all. The web scripts skip it — they compile no
Rust.

Two things cannot be discovered reliably and are read from the environment; set
them once, per machine:

| Variable | What it is for |
|---|---|
| `SAVI_LIBCLANG_PATH` | directory holding a **libclang 21 or older** `.dll`, for bindgen — see (3) |
| `SAVI_CLANG_RESOURCE_DIR` | a `lib/clang/<major>` whose `include/` survived, if your LLVM install lost its own |
| `SAVI_CLANG_CL`, `SAVI_NINJA` | override the auto-detected tools |

```powershell
[Environment]::SetEnvironmentVariable('SAVI_LIBCLANG_PATH', 'C:\path\to\libclang-19\bin', 'User')
pnpm build:windows        # or dev:remote:desktop, dev:local:desktop
```

1. **ggml hard-refuses MSVC on Arm** — `MSVC is not supported for ARM, use
   clang` (`ggml/src/ggml-cpu/CMakeLists.txt`). Hence `CC`/`CXX=clang-cl`.
   clang-cl is MSVC-ABI, so the Rust target stays `-msvc` and linking is
   unchanged.
2. **`CC`/`CXX` alone do not reach CMake.** cmake-rs only passes
   `-DCMAKE_C_COMPILER` when `msvc && is_ninja` (`cmake-0.1.58` `src/lib.rs`);
   under the default Visual Studio generator it is silently dropped and CMake
   auto-detects MSVC anyway — *"The C compiler identification is MSVC 19.51"*,
   straight back into (1). Pinning `CMAKE_GENERATOR=Ninja` is what closes this.
3. **bindgen 0.71 (pinned by whisper-rs-sys 0.13) miscompiles against
   libclang 22.** It emits `whisper_full_params` as a forward declaration —
   `pub struct whisper_full_params { pub _address: u8 }` — while still asserting
   the real 264-byte layout, so the crate dies at
   `attempt to compute 1_usize - 264_usize, which would overflow`. The header
   itself parses fine under clang 22; only bindgen mis-reads it. Point
   `SAVI_LIBCLANG_PATH` at a **libclang 19** DLL. It is needed *only* for bindgen, so
   it can differ from the `clang-cl` doing the compiling — which it must, since
   MSVC 14.51's `yvals_core.h` static-asserts `Clang 20 or newer`. Setting
   `WHISPER_DONT_GENERATE_BINDINGS=1` is not a way out: the crate's shipped
   bindings are LP64 and fail their own layout asserts here (`12 != 16`,
   `208 != 216`).
4. **Clang 22 rejects ggml's fp16 pun.** ggml typedefs
   `ggml_fp16_internal_t` as `uint16_t` whenever `_MSC_VER` is defined — which
   clang-cl does define — then assigns those pointers to `__fp16 *`. Same size
   and alignment, benign, and fixed upstream later; Clang 22 makes
   `-Wincompatible-pointer-types` an error by default. Hence the `-Wno-error`.

**The Arm MSI is mislabelled, not absent.** `pnpm build:windows` does emit
`Savi_<v>_x64_en-US.msi` and `Savi_<v>_x64-setup.exe` on an Arm host — tauri
falls back to its `wix\x64` path and stamps `x64` into both names, even though
the binary inside is `AA64`. Don't ship those; build with
`--bundles nsis` and an explicit `--target aarch64-pc-windows-msvc`, as CI does.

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
  the counterpart of Gatekeeper's Privacy & Security → Open Anyway. Authenticode signing is a
  productization task, alongside macOS notarization.
