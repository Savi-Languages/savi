import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import ReadingImport from "../../../packages/ui/src/views/ReadingImport";
import { ReadingRepository } from "../../../packages/ui/src/lib/readingRepository";
import { configureReadingTranscription } from "../../../packages/ui/src/lib/readingImportMedia";
import "../../../packages/ui/src/styles.css";
const values = new Map<string, unknown>();
const repository = new ReadingRepository("isolated-capture-fixture", {
  async get<T>(key: string) {
    return values.get(key) as T | undefined;
  },
  async put<T>(key: string, value: T) {
    values.set(key, value);
  },
  async all<T>() {
    return [] as T[];
  },
});
configureReadingTranscription({
  models: [{ id: "fixture", label: "Fixture" }],
  description: "Fixture",
  async transcribe() {
    return {
      id: crypto.randomUUID(),
      lang: "ja",
      title: "Recording",
      author: "",
      sentences: [{ text: "雨です。", startMs: 0, endMs: 1000 }],
    };
  },
});
const recording = new File(["fixture"], "Device recording.wav", {
  type: "audio/wav",
});
function Fixture() {
  const [which, setWhich] = useState<"file" | "capture" | null>(null);
  return (
    <>
      <button onClick={() => setWhich("file")}>Open file import</button>
      <button onClick={() => setWhich("capture")}>Open recorded audio</button>
      {which && (
        <ReadingImport
          key={which}
          repository={repository}
          lang="ja"
          onClose={() => setWhich(null)}
          onAdded={() => {
            throw Error("Unexpected cloud save");
          }}
          initialAudio={which === "capture" ? recording : undefined}
          draftId={which === "capture" ? "capture-fixture" : undefined}
        />
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
