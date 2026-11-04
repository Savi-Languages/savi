import { pipeline, env } from "@huggingface/transformers";
// Models come from the public Hub; audio is processed in this worker only.
env.allowLocalModels = false;
self.onmessage = async (
  event: MessageEvent<{ audio: Float32Array; model: string; lang: string }>,
) => {
  try {
    const allowed = [
      "Xenova/whisper-tiny",
      "Xenova/whisper-small",
      "Xenova/whisper-medium",
      "onnx-community/whisper-large-v3-turbo",
    ];
    if (!allowed.includes(event.data.model))
      throw Error("Unsupported transcription model.");
    const transcribe = await pipeline(
      "automatic-speech-recognition",
      event.data.model,
      {
        device: "wasm",
        dtype: "q8",
        progress_callback: (progress) =>
          self.postMessage({ type: "download", progress }),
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
    self.postMessage({
      type: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
