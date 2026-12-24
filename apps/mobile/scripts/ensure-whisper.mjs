import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const root = fileURLToPath(new URL("../native/vendor/", import.meta.url));
if (!existsSync(root + "whisper.cpp-1.7.6/include/whisper.h")) {
  mkdirSync(root, { recursive: true });
  const archive = root + "whisper-v1.7.6.tar.gz";
  if (!existsSync(archive)) {
    const response = await fetch(
      "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.7.6.tar.gz",
    );
    if (!response.ok) throw Error("Whisper source download failed");
    writeFileSync(archive, new Uint8Array(await response.arrayBuffer()));
  }
  if (
    createHash("sha256").update(readFileSync(archive)).digest("hex") !==
    "166140e9a6d8a36f787a2bd77f8f44dd64874f12dd8359ff7c1f4f9acb86202e"
  )
    throw Error("Whisper source checksum mismatch");
  const result = spawnSync("tar", ["-xzf", archive, "-C", root], {
    stdio: "inherit",
  });
  if (result.status !== 0) throw Error("Whisper source extraction failed");
}
