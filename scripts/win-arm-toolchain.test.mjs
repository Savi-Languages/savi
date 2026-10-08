// node --test scripts/win-arm-toolchain.test.mjs
//
// Covers the decisions only. `discover()` reads a real LLVM install off disk
// and `applyWinArmToolchain` exits the process, so both stay untested;
// `resolveWinArmToolchain` is pure precisely so everything that MATTERS —
// which gaps get filled, which are left alone, and which are fatal — is not.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  BINDGEN_MAX_CLANG_MAJOR,
  isWindowsOnArm,
  resolveWinArmToolchain,
} from "./win-arm-toolchain.mjs";

/** Everything present, so a case can knock out one piece at a time. */
const FOUND = {
  clangCl: "C:\\Program Files\\LLVM\\bin\\clang-cl.exe",
  ninjaDir: "C:\\ninja",
  libclangDir: null,
  libclangMajor: 19,
  resourceDir: null,
  resourceHeadersOk: true,
};

const onArm = (env = {}, found = FOUND) =>
  resolveWinArmToolchain({ platform: "win32", arch: "arm64", env, found });

test("does nothing off Windows", () => {
  for (const platform of ["darwin", "linux"]) {
    const result = resolveWinArmToolchain({
      platform,
      arch: "arm64",
      found: FOUND,
    });
    assert.equal(result.applies, false);
    assert.deepEqual(result.env, {});
  }
});

test("does nothing on x64 Windows, where MSVC builds ggml fine", () => {
  const result = resolveWinArmToolchain({
    platform: "win32",
    arch: "x64",
    found: FOUND,
  });
  assert.equal(result.applies, false);
  assert.deepEqual(result.env, {});
});

test("an emulated x64 Node on Arm hardware still counts as Arm", () => {
  // process.arch lies under emulation; PROCESSOR_ARCHITEW6432 does not.
  assert.equal(
    isWindowsOnArm({
      platform: "win32",
      arch: "x64",
      env: { PROCESSOR_ARCHITEW6432: "ARM64" },
    }),
    true,
  );
  const result = resolveWinArmToolchain({
    platform: "win32",
    arch: "x64",
    env: { PROCESSOR_ARCHITEW6432: "ARM64" },
    found: FOUND,
  });
  assert.equal(result.applies, true);
  assert.equal(result.env.CC, "C:/Program Files/LLVM/bin/clang-cl.exe");
});

test("on Arm it sets the compiler, the generator, and the fp16 escape", () => {
  const { env, error, warnings } = onArm({ PATH: "C:\\already" });
  assert.equal(error, undefined);
  assert.deepEqual(warnings, []);
  // Forward slashes: CMake reads a backslash in its cache as an escape.
  assert.equal(env.CC, "C:/Program Files/LLVM/bin/clang-cl.exe");
  assert.equal(env.CXX, env.CC);
  assert.equal(env.CMAKE_GENERATOR, "Ninja");
  assert.match(env.CFLAGS, /-Wno-error=incompatible-pointer-types/);
  assert.match(env.CXXFLAGS, /-Wno-error=incompatible-pointer-types/);
});

test(
  "ninja goes on PATH, " +
    "because CMake looks the backend up there " +
    "itself",
  () => {
    const { env } = onArm({ PATH: "C:\\already" });
    assert.equal(
      env.PATH,
      "C:\\Program Files\\LLVM\\bin;C:\\ninja;C:\\already",
    );
  },
);

test("ninja is not prepended twice when it is already on PATH", () => {
  const { env } = onArm({ PATH: "C:\\NINJA;C:\\already" });
  // Case-insensitively already there, so only the clang directory is added.
  assert.equal(env.PATH, "C:\\Program Files\\LLVM\\bin;C:\\NINJA;C:\\already");
});

test(
  "PATH is left entirely alone when " +
    "both directories are already on " +
    "it",
  () => {
    const { env } = onArm({ PATH: "C:\\Program Files\\LLVM\\bin;C:\\ninja" });
    assert.equal(env.PATH, undefined);
  },
);

test("PATH spelled Windows-style is extended in place, not duplicated", () => {
  const { env } = onArm({ Path: "C:\\already" });
  assert.equal(env.Path, "C:\\Program Files\\LLVM\\bin;C:\\ninja;C:\\already");
  assert.equal(env.PATH, undefined, "no second PATH key in a different case");
});

test(
  "a developer who sets CC keeps it — this fills gaps, " +
    "it does not overrule",
  () => {
    const { env } = onArm({ CC: "my-clang-cl", PATH: "" });
    assert.equal(env.CC, undefined);
    assert.equal(env.CXX, undefined, "CC and CXX move as a pair");
    assert.equal(
      env.CMAKE_GENERATOR,
      "Ninja",
      "unrelated gaps are still filled",
    );
  },
);

test("an inherited CC still gets its own directory onto PATH", () => {
  // The case that bit for real: CC/CXX persisted as Windows *user* variables,
  // so the compiler branch is skipped — and without this, cc-rs cannot find
  // plain `clang` and every cc-rs crate dies at ToolNotFound.
  const { env } = onArm({
    CC: "C:/Program Files/LLVM/bin/clang-cl.exe",
    PATH: "C:\\already",
  });
  assert.ok(
    env.PATH.split(";").includes("C:\\Program Files\\LLVM\\bin"),
    "clang's directory is reachable even though we did not choose the compiler",
  );
});

test(
  "a bare CC name has no directory to contribute, " + "and is not guessed at",
  () => {
    const { env } = onArm({ CC: "clang-cl", PATH: "C:\\already" });
    assert.ok(
      !/LLVM/.test(env.PATH ?? ""),
      "nothing invented from a bare name",
    );
    assert.ok(
      env.PATH.includes("C:\\ninja"),
      "the generator backend still lands",
    );
  },
);

test(
  "an explicit CMAKE_GENERATOR is left alone, " + "and ninja stays off PATH",
  () => {
    const { env } = onArm({
      CMAKE_GENERATOR: "Visual Studio 18 2026",
      PATH: "C:\\already",
    });
    assert.equal(env.CMAKE_GENERATOR, undefined);
    assert.ok(
      !env.PATH.includes("ninja"),
      "no generator of ours means no backend of ours",
    );
    // clang still goes on, though: cc-rs needs it by name for every cc-rs
    // crate, whichever generator CMake ends up using.
    assert.equal(env.PATH, "C:\\Program Files\\LLVM\\bin;C:\\already");
  },
);

test("the fp16 flag is not added to CFLAGS twice", () => {
  const { env } = onArm({
    CFLAGS: "-O2 -Wno-error=incompatible-pointer-types",
    PATH: "",
  });
  assert.equal(env.CFLAGS, undefined, "already present, so left untouched");
});

test("existing CFLAGS are preserved, not replaced", () => {
  const { env } = onArm({ CFLAGS: "-DFOO=1", PATH: "" });
  assert.equal(env.CFLAGS, "-DFOO=1 -Wno-error=incompatible-pointer-types");
});

test("no clang-cl is fatal, and says why MSVC will not do", () => {
  const result = onArm({ PATH: "" }, { ...FOUND, clangCl: null });
  assert.equal(result.applies, true);
  assert.match(result.error, /clang-cl not found/);
  assert.match(result.error, /cannot be built for Arm with MSVC/);
  assert.deepEqual(
    result.env,
    {},
    "nothing applied when the build cannot work",
  );
});

test(
  "no ninja is fatal, " +
    "because CC would be silently dropped without " +
    "it",
  () => {
    const result = onArm({ PATH: "" }, { ...FOUND, ninjaDir: null });
    assert.match(result.error, /ninja not found/);
    assert.match(result.error, /CMAKE_C_COMPILER/);
  },
);

test("SAVI_LIBCLANG_PATH is what bindgen gets pointed at", () => {
  const { env } = onArm(
    { PATH: "" },
    { ...FOUND, libclangDir: "C:\\libclang19\\bin" },
  );
  assert.equal(env.LIBCLANG_PATH, "C:\\libclang19\\bin");
});

test(
  "a too-new libclang warns with the " + "symptom it will actually produce",
  () => {
    const { env, warnings } = onArm(
      { PATH: "" },
      {
        ...FOUND,
        libclangDir: null,
        libclangMajor: BINDGEN_MAX_CLANG_MAJOR + 1,
      },
    );
    assert.equal(env.LIBCLANG_PATH, undefined);
    assert.equal(warnings.length, 1);
    // The overflow is the message a developer will actually see; naming it here
    // is what connects the two.
    assert.match(warnings[0], /1_usize - 264_usize/);
    assert.match(warnings[0], /SAVI_LIBCLANG_PATH/);
  },
);

test("a libclang old enough for bindgen 0.71 warns about nothing", () => {
  const { warnings } = onArm(
    { PATH: "" },
    { ...FOUND, libclangDir: null, libclangMajor: BINDGEN_MAX_CLANG_MAJOR },
  );
  assert.deepEqual(warnings, []);
});

test("an explicit LIBCLANG_PATH silences the discovery entirely", () => {
  const { env, warnings } = onArm(
    { LIBCLANG_PATH: "C:\\mine", PATH: "" },
    { ...FOUND, libclangDir: null, libclangMajor: 99 },
  );
  assert.equal(env.LIBCLANG_PATH, undefined, "already set, so left alone");
  assert.deepEqual(warnings, [], "and no warning about a choice already made");
});

test(
  "an unreadable libclang version " +
    "warns too — silence would be a " +
    "trap",
  () => {
    // A broken LLVM install has no lib/clang/<major> at all, so the version is
    // unknown rather than known-good. Treat that as suspect, not as fine.
    const { warnings } = onArm(
      { PATH: "" },
      { ...FOUND, libclangMajor: undefined },
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /could not be read/);
    assert.match(warnings[0], /1_usize - 264_usize/);
  },
);

test(
  "a broken install's resource dir is " + "threaded through to the compiler",
  () => {
    const { env, warnings } = onArm(
      { PATH: "" },
      {
        ...FOUND,
        resourceHeadersOk: false,
        resourceDir: "C:\\llvmres\\lib\\clang\\22",
      },
    );
    assert.match(env.CFLAGS, /-resource-dir=C:\/llvmres\/lib\/clang\/22/);
    assert.match(env.CXXFLAGS, /-resource-dir=/);
    assert.deepEqual(
      warnings,
      [],
      "an override supplied means nothing to warn about",
    );
  },
);

test(
  "missing resource headers with no " +
    "override warns before the build " +
    "starts",
  () => {
    const { warnings } = onArm(
      { PATH: "" },
      { ...FOUND, resourceHeadersOk: false },
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /arm_neon\.h/);
    assert.match(warnings[0], /SAVI_CLANG_RESOURCE_DIR/);
  },
);

test(
  "clang's own directory goes on PATH, " + "or every other cc-rs crate fails",
  () => {
    // cc-rs runs a family-detection step that invokes plain `clang` BY NAME, so
    // an absolute CC alone left ring at: ToolNotFound: failed to find tool
    // "clang".
    const { env } = onArm({ PATH: "C:\\already" });
    const entries = env.PATH.split(";");
    assert.ok(
      entries.includes("C:\\Program Files\\LLVM\\bin"),
      "clang dir is reachable",
    );
    assert.ok(entries.includes("C:\\ninja"), "and ninja is still there too");
    assert.equal(
      entries.at(-1),
      "C:\\already",
      "existing PATH is kept, and kept last",
    );
  },
);

test("a PATH entry already present is not added a second time", () => {
  // Trailing separator must not defeat the comparison.
  const { env } = onArm({ PATH: "C:\\Program Files\\LLVM\\bin\\;C:\\already" });
  assert.equal(env.PATH.split(";").filter((e) => /LLVM/i.test(e)).length, 1);
  assert.ok(
    env.PATH.includes("C:\\ninja"),
    "the genuinely missing one is still added",
  );
});

test(
  "the PATH it builds is Windows-shaped on ANY host, " + "including CI's macOS",
  () => {
    // This module reasons about a Windows machine wherever it happens to run.
    // Using node:path's default export made that untrue off Windows: the
    // separator became ":" and dirname of a backslashed path became ".", so the
    // toolchain produced nonsense and `pnpm test:scripts` failed on
    // macos-latest while passing on the Windows box it was written on.
    const { env } = onArm({ PATH: String.raw`C:\already` });
    assert.ok(
      env.PATH.includes(";"),
      "joined with ';', not the host separator",
    );
    assert.ok(
      !env.PATH.includes(":C:"),
      "no POSIX ':' ever separates two entries",
    );
    assert.ok(
      env.PATH.split(";").includes(String.raw`C:\Program Files\LLVM\bin`),
      "clang's directory survives Windows dirname rather than collapsing to " +
        "'.'",
    );
  },
);

test("an inherited CC's directory is taken with Windows rules too", () => {
  const { env } = onArm({ CC: String.raw`C:\LLVM\bin\clang-cl.exe`, PATH: "" });
  assert.ok(env.PATH.split(";").includes(String.raw`C:\LLVM\bin`));
});
