import {
  parseReadingImport,
  validateReadingDocument,
  type ReadingDocument,
  type ReadingSentence,
} from "./reading";
export let READING_MODELS = [
  { id: "Xenova/whisper-tiny", label: "Tiny · fastest" },
  { id: "Xenova/whisper-small", label: "Small · balanced" },
  { id: "Xenova/whisper-medium", label: "Medium · higher accuracy" },
  {
    id: "onnx-community/whisper-large-v3-turbo",
    label: "Large Turbo · most memory",
  },
];
export interface ReadingTranscriptionHost {
  models: { id: string; label: string }[];
  description: string;
  transcribe(
    file: File,
    lang: string,
    model: string,
    onProgress: (status: string) => void,
    signal: AbortSignal,
  ): Promise<ReadingDocument>;
}
let transcriptionHost: ReadingTranscriptionHost | null = null;
const browserModels = READING_MODELS;
function browserAudioDecoder() {
  const browser = globalThis as typeof globalThis & {
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
  };
  return browser.OfflineAudioContext ?? browser.webkitOfflineAudioContext;
}
export function canTranscribeReadingAudio(): boolean {
  return (
    !!transcriptionHost ||
    (!!browserAudioDecoder() && typeof Worker !== "undefined")
  );
}
export function configureReadingTranscription(
  host: ReadingTranscriptionHost | null,
) {
  transcriptionHost = host;
  READING_MODELS = host?.models ?? browserModels;
}
const modelKey = () =>
  transcriptionHost ? "soak.transcript.native" : "soak.transcript.browser";

export function saveReadingDefaultModel(id: string) {
  if (!READING_MODELS.some((model) => model.id === id)) return false;
  try {
    localStorage.setItem(modelKey(), id);
    return true;
  } catch {
    return false;
  }
}

export function readingDefaultModel() {
  const fallback = transcriptionHost?.models[0]?.id ?? "Xenova/whisper-small";
  try {
    const saved = localStorage.getItem(modelKey());
    return READING_MODELS.find((model) => model.id === saved)?.id ?? fallback;
  } catch {
    return fallback;
  }
}
export const readingModelDescription = () =>
  transcriptionHost?.description ??
  "The first run downloads and caches a model. Larger models can need " +
    "several GB of memory. Your audio is processed locally. Machine " +
    "transcripts and timings may need correction.";
export async function extractReadingPdf(
  file: File,
  lang: string,
  onProgress: (text: string) => void,
  signal: AbortSignal,
): Promise<ReadingDocument> {
  if (file.size > 10 * 1024 * 1024)
    throw Error("PDF must be smaller than 10 MB.");
  signal.throwIfAborted();
  onProgress("Opening PDF…");
  const pdfjs = await import("pdfjs-dist");
  const { default: workerUrl } =
    await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  const loading = pdfjs.getDocument({ data, isEvalSupported: false });
  const abort = () => void loading.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const pdf = await loading.promise;
    if (pdf.numPages > 1000) throw Error("PDF exceeds 1,000 pages.");
    const parts: string[] = [];
    let characters = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      signal.throwIfAborted();
      onProgress(`Extracting PDF · page ${n} of ${pdf.numPages}`);
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) =>
          "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "",
        )
        .join("");
      characters += text.length;
      if (characters > 2_000_000)
        throw Error("PDF exceeds two million characters.");
      parts.push(text);
      page.cleanup();
    }
    if (!parts.join("").trim())
      throw Error(
        "This PDF has no selectable text. Use a text PDF or an aligned " +
          "transcript.",
      );
    return parseReadingImport(
      file.name.replace(/\.pdf$/i, ".txt"),
      parts.join("\n"),
      lang,
    );
  } finally {
    signal.removeEventListener("abort", abort);
    await loading.destroy();
  }
}
interface Transcript {
  text: string;
  chunks?: { text: string; timestamp: [number | null, number | null] }[];
}
export function readingFromTranscript(
  result: Transcript,
  filename: string,
  lang: string,
): ReadingDocument {
  const chunks = result.chunks?.length
    ? result.chunks
    : [{ text: result.text, timestamp: [null, null] as [null, null] }];
  const sentences: ReadingSentence[] = chunks
    .filter((c) => c.text.trim())
    .map((c) => {
      const [s, e] = c.timestamp;
      return {
        text: c.text.trim(),
        ...(typeof s === "number" && typeof e === "number" && s >= 0 && e > s
          ? { startMs: Math.round(s * 1000), endMs: Math.round(e * 1000) }
          : {}),
      };
    });
  return validateReadingDocument({
    id: crypto.randomUUID(),
    title: filename.replace(/\.[^.]+$/, ""),
    author: "",
    lang,
    sentences,
  });
}
export function transcriptionWorkerError(detail: string): Error {
  const cause = new Error(detail);
  if (detail === "Offline transcription files missing")
    return new Error(
      "This model isn’t ready offline. Use it once while connected or " +
        "add a transcript file.",
      { cause },
    );
  const failed =
    /failed to (fetch|download)|load failed|network(error| request)/i;
  if (failed.test(detail))
    return new Error(
      "Transcription files couldn’t download. Check your connection and retry.",
      { cause },
    );
  if (/out of memory|allocation failed/i.test(detail))
    return new Error(
      "This model needs more memory. Choose a smaller model and retry.",
      { cause },
    );
  return new Error(
    "Local transcription couldn’t finish. Retry or add a transcript file.",
    { cause },
  );
}

export async function transcribeReadingAudio(
  file: File,
  lang: string,
  model: string,
  onProgress: (status: string) => void,
  signal: AbortSignal,
): Promise<ReadingDocument> {
  if (transcriptionHost)
    return transcriptionHost.transcribe(file, lang, model, onProgress, signal);
  const offline = globalThis.navigator?.onLine === false;
  if (file.size > 20 * 1024 * 1024)
    throw Error(
      "On-device transcription supports audio up to 20 MB. Import an " +
        "aligned transcript for larger audiobooks.",
    );
  signal.throwIfAborted();
  onProgress("Decoding audio on this device…");
  signal.throwIfAborted();
  const Decoder = browserAudioDecoder();
  if (!Decoder || typeof Worker === "undefined") {
    throw Error("Add a transcript to import audio in this browser.");
  }
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  const context = new Decoder(1, 1, 16000);
  const decoded = await context.decodeAudioData(bytes);
  signal.throwIfAborted();
  if (decoded.duration > 90 * 60)
    throw Error("Transcribe chapters shorter than 90 minutes.");
  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const channel = decoded.getChannelData(c);
    for (let i = 0; i < channel.length; i++)
      mono[i] += channel[i] / decoded.numberOfChannels;
  }
  signal.throwIfAborted();
  const worker = new Worker(
    new URL("../workers/readingTranscription.worker.ts", import.meta.url),
    { type: "module" },
  );
  const result = await new Promise<Transcript>((resolve, reject) => {
    let closed = false;
    let slow: ReturnType<typeof setTimeout>;
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(slow);
      signal.removeEventListener("abort", abort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
    const abort = () => {
      finish();
      reject(
        new DOMException(
          "Import paused. You can retry from the saved files.",
          "AbortError",
        ),
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    const progress = (message: string) => {
      if (closed) return;
      try {
        onProgress(message);
      } catch (error) {
        finish();
        reject(error);
      }
    };
    slow = setTimeout(
      () =>
        progress(
          "This is taking longer than usual. Keep this page open or cancel " +
            "and try a smaller model or add a transcript file.",
        ),
      30000,
    );
    worker.onerror = (e) => {
      finish();
      reject(transcriptionWorkerError(e.message));
    };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "done") {
        finish();
        resolve(m.result);
      } else if (m.type === "error") {
        finish();
        reject(transcriptionWorkerError(String(m.error ?? "")));
      } else if (m.type === "transcribing")
        progress("Transcribing on this device… Keep this page open.");
      else if (m.type === "download") {
        if (offline) return;
        const p = m.progress;
        progress(
          p.status === "progress"
            ? `Downloading ${p.file ?? "model"} · ` +
                `${Math.round(p.progress ?? 0)}%`
            : p.status === "ready"
              ? "Model ready"
              : "Loading model · first use may download hundreds of MB",
        );
      }
    };
    progress("Loading the on-device transcription model…");
    if (closed) return;
    try {
      worker.postMessage({ audio: mono, lang, model, offline }, [mono.buffer]);
    } catch (error) {
      finish();
      reject(error);
    }
  });
  signal.throwIfAborted();
  return readingFromTranscript(result, file.name, lang);
}
