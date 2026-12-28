import { sampleAudio } from "./sampleAudio";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import ReadingImport from "../../../packages/ui/src/views/ReadingImport";
import { ReadingRepository } from "@ui/lib/readingRepository";
import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
import "../src/index.css";
import "@ui/coast/tokens.css";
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
      sentences: [
        { text: "雨です。", startMs: 0, endMs: 2400 },
        { text: "雨でした。", startMs: 2400, endMs: 5200 },
      ],
    };
  },
});
const recording = new File([sampleAudio(6)], "Device recording.wav", {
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
