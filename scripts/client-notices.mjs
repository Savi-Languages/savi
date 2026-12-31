import { readFileSync } from "node:fs";

const shared = [
  "../packages/ui/src/coast/studio/notices.txt",
  "../crates/savi-study/src/data/KANJI-LEVELS-LICENSE.txt",
];
const mobile = [
  "whisper.cpp-LICENSE.txt",
  "whisper-model-LICENSE.txt",
  "fzstd-LICENSE.txt",
  "fflate-LICENSE.txt",
  "sql.js-LICENSE.txt",
].map((name) => "../docs/mobile/licenses/" + name);

export function checkSharedNotices(text) {
  const normalize = (s) => s.replaceAll("\r\n", "\n").trim();
  const packaged = normalize(text);
  for (const path of shared) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    if (!source.trim() || !packaged.includes(normalize(source)))
      throw Error("Missing or modified client notice for " + path);
  }
}

// Include the notices even when Vite eliminates the Reading UI from a
// setup-only build or a QA entry point.
export function clientNotices({ native = false } = {}) {
  return {
    name: "client-third-party-notices",
    generateBundle() {
      const files = native ? [...shared, ...mobile] : shared;
      const source = files
        .map((path) => {
          const body = readFileSync(new URL(path, import.meta.url), "utf8");
          if (!body.trim()) throw Error("Empty license " + path);
          return path.split("/").at(-1) + "\n\n" + body;
        })
        .join("\n\n");
      this.emitFile({
        type: "asset",
        fileName: "THIRD_PARTY_NOTICES.txt",
        source,
      });
    },
  };
}
