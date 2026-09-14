import { registerPlugin } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { FileTransfer } from "@capacitor/file-transfer";
import { api } from "@savi/ui";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
import type { ReadingTranscriptionHost } from "../../../packages/ui/src/lib/readingImportMedia";
import { encodeReadingWav } from "../../../packages/ui/src/lib/readingLocalTools";
import {
  prepareSamples,
  transcriptDocument,
  type NativeSegment,
} from "./transcriptionResult";
const engine = registerPlugin<{
  verifyModel(input: { modelUrl: string }): Promise<{ valid: boolean }>;
  transcribe(input: {
    modelUrl: string;
    audioUrl: string;
    lang: string;
  }): Promise<{ segments: NativeSegment[] }>;
  cancel(): Promise<void>;
}>("SaviTranscription");
const MODEL_URL =
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin";
let busy = false;
export const nativeTranscription: ReadingTranscriptionHost = {
  models: [{ id: "native-tiny", label: "Tiny multilingual · 75 MB" }],
  description:
    "The first import downloads a verified 75 MB speech model. Audio stays on this device. Use a chapter under 15 minutes and 20 MB, and keep Savi open while it transcribes. Review the machine transcript and timings. Pausing stops transcription; a model download already started may finish in the background.",
  async transcribe(file, lang, model, onProgress, signal) {
    signal.throwIfAborted();
    if (busy)
      throw Error(
        "A local transcription or model download is still finishing. Try again shortly.",
      );
    if (model !== "native-tiny")
      throw Error("Choose the Tiny multilingual model for this device.");
    if (file.size > 20 * 1024 * 1024)
      throw Error("Choose an audio file smaller than 20 MB.");
    const owner = accountSubject(api.token);
    let hidden = false,
      started = false;
    const check = () => {
      signal.throwIfAborted();
      if (hidden)
        throw Error(
          "Transcription paused when Savi left the foreground. Reopen the import to retry.",
        );
      if (accountSubject(api.token) !== owner)
        throw Error("Account changed. Reopen the import.");
    };
    const cancel = () => {
      if (started) void engine.cancel().catch(() => {});
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        hidden = true;
        cancel();
      }
    };
    const path = `transcription/${crypto.randomUUID()}.wav`;
    busy = true;
    signal.addEventListener("abort", cancel, { once: true });
    document.addEventListener("visibilitychange", visibility);
    try {
      onProgress("Decoding audio on this device…");
      const decoded = await new OfflineAudioContext(
        1,
        1,
        16000,
      ).decodeAudioData(await file.arrayBuffer());
      check();
      const mono = prepareSamples(
        Array.from({ length: decoded.numberOfChannels }, (_, n) =>
          decoded.getChannelData(n),
        ),
        decoded.sampleRate,
      );
      const modelPath = "models/ggml-tiny.bin";
      await Filesystem.mkdir({
        path: "models",
        directory: Directory.Data,
        recursive: true,
      }).catch(() => {});
      const { uri: modelUrl } = await Filesystem.getUri({
        path: modelPath,
        directory: Directory.Data,
      });
      onProgress("Checking the downloaded speech model…");
      if (!(await engine.verifyModel({ modelUrl })).valid) {
        check();
        const partial = `models/${crypto.randomUUID()}.partial`;
        const { uri: partialUrl } = await Filesystem.getUri({
          path: partial,
          directory: Directory.Data,
        });
        const listener = await FileTransfer.addListener("progress", (event) => {
          if (!signal.aborted && !hidden && event.url === MODEL_URL)
            onProgress(
              `Downloading speech model · ${Math.min(100, Math.round((event.bytes / 77691713) * 100))}% of 75 MB`,
            );
        });
        try {
          onProgress("Downloading speech model · 75 MB…");
          await FileTransfer.downloadFile({
            url: MODEL_URL,
            path: partialUrl,
            progress: true,
            connectTimeout: 20000,
            readTimeout: 60000,
          });
          check();
          onProgress("Verifying speech model…");
          if (!(await engine.verifyModel({ modelUrl: partialUrl })).valid)
            throw Error(
              "Speech model verification failed. Check your connection and retry.",
            );
          check();
          await Filesystem.deleteFile({
            path: modelPath,
            directory: Directory.Data,
          }).catch(() => {});
          await Filesystem.rename({
            from: partial,
            to: modelPath,
            directory: Directory.Data,
          });
        } finally {
          await listener.remove();
          await Filesystem.deleteFile({
            path: partial,
            directory: Directory.Data,
          }).catch(() => {});
        }
      }
      check();
      const bytes = encodeReadingWav(mono);
      for (let offset = 0; offset < bytes.length; offset += 65536) {
        check();
        const data = btoa(
          Array.from(bytes.subarray(offset, offset + 65536), (b) =>
            String.fromCharCode(b),
          ).join(""),
        );
        if (offset === 0)
          await Filesystem.writeFile({
            path,
            directory: Directory.Cache,
            data,
            recursive: true,
          });
        else
          await Filesystem.appendFile({
            path,
            directory: Directory.Cache,
            data,
          });
      }
      check();
      const { uri: audioUrl } = await Filesystem.getUri({
        path,
        directory: Directory.Cache,
      });
      check();
      onProgress("Transcribing on this device · keep Savi open…");
      started = true;
      const result = await engine.transcribe({ audioUrl, modelUrl, lang });
      check();
      return transcriptDocument(
        result.segments,
        file.name,
        lang,
        mono.length / 16,
      );
    } finally {
      signal.removeEventListener("abort", cancel);
      document.removeEventListener("visibilitychange", visibility);
      await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(
        () => {},
      );
      busy = false;
    }
  },
};
