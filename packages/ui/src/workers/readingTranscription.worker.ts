import { pipeline } from "@huggingface/transformers";
import { prepareSpeechRuntime } from "./speechRuntime";

self.onmessage = async (
  event: MessageEvent<{
    audio: Float32Array;
    model: string;
    lang: string;
    offline: boolean;
  }>,
) => {
  const offline = event.data.offline || self.navigator.onLine === false;
  try {
    const allowed = [
      "Xenova/whisper-tiny",
      "Xenova/whisper-small",
      "Xenova/whisper-medium",
      "onnx-community/whisper-large-v3-turbo",
    ];
    if (!allowed.includes(event.data.model))
      throw Error("Unsupported transcription model.");
    await prepareSpeechRuntime(offline);
    const transcribe = await pipeline(
      "automatic-speech-recognition",
      event.data.model,
      {
        device: "wasm",
        dtype: "q8",
        local_files_only: offline,
        progress_callback: (progress) => {
          if (!offline) self.postMessage({ type: "download", progress });
        },
      },
    );
    self.postMessage({ type: "transcribing" });
    try {
      const result = await transcribe(event.data.audio, {
        language: event.data.lang,
        task: "transcribe",
        return_timestamps: true,
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      self.postMessage({ type: "done", result });
    } finally {
      await transcribe.dispose();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    self.postMessage({
      type: "error",
      error:
        offline && /local_files_only|allowRemoteModels/.test(message)
          ? "Offline transcription files missing"
          : message,
    });
  }
};
