import { Capacitor, registerPlugin } from "@capacitor/core";
export interface CaptureEntry {
  id: string;
  sessionId?: string;
  partNumber?: number;
  state: "recording" | "ready" | "silent" | "interrupted" | "error";
  createdAt: number;
  durationMs: number;
  error: string;
}
export interface CaptureStatus {
  supported: boolean;
  recording: boolean;
  requesting: boolean;
  durationMs: number;
  entries: CaptureEntry[];
  error: string;
}
export const capturePlatform = Capacitor.getPlatform();
export const captureAvailable =
  capturePlatform === "android" || capturePlatform === "ios";
export const capture = registerPlugin<{
  selectOwner(input: { owner: string }): Promise<void>;
  start(input: { owner: string }): Promise<void>;
  stop(input: { owner: string }): Promise<void>;
  status(input: { owner: string }): Promise<CaptureStatus>;
  audio(input: { owner: string; id: string }): Promise<{ url: string }>;
  remove(input: { owner: string; id: string }): Promise<void>;
}>("SaviCapture");
/** Copy only an explicitly chosen, finalized, bounded private recording. */
export async function captureFile(
  owner: string,
  id: string,
  signal: AbortSignal,
  partNumber?: number,
  state?: CaptureEntry["state"],
): Promise<File> {
  signal.throwIfAborted();
  const { url } = await capture.audio({ owner, id });
  signal.throwIfAborted();
  // Capacitor iOS serves media as URLResponse (no HTTP status) unless Range is
  // present. Its range handler returns HTTP 206 and the complete requested PCM.
  const response = await fetch(Capacitor.convertFileSrc(url), {
    signal,
    ...(capturePlatform === "ios" ? { headers: { Range: "bytes=0-" } } : {}),
  });
  if (!response.ok) throw Error("This recording could not be opened");
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  if (bytes.byteLength <= 44 || bytes.byteLength > 19_200_044)
    throw Error("This recording has no usable audio");
  const header = new DataView(bytes);
  const payload = bytes.byteLength - 44;
  const declared = header.getUint32(40, true);
  const text = (offset: number, count: number) =>
    String.fromCharCode(...new Uint8Array(bytes, offset, count));
  if (
    text(0, 4) !== "RIFF" ||
    text(8, 8) !== "WAVEfmt " ||
    text(36, 4) !== "data" ||
    header.getUint32(4, true) !== declared + 36 ||
    header.getUint32(16, true) !== 16 ||
    header.getUint16(20, true) !== 1 ||
    header.getUint16(22, true) !== 1 ||
    header.getUint32(24, true) !== 16000 ||
    header.getUint32(28, true) !== 32000 ||
    header.getUint16(32, true) !== 2 ||
    header.getUint16(34, true) !== 16 ||
    declared > payload ||
    declared % 2 !== 0 ||
    payload % 2 !== 0
  )
    throw Error("This recording has no usable audio");
  if (declared !== payload) {
    // Android checkpoints lengths once per second. A process exit can leave
    // complete PCM frames after that checkpoint. Fix only the review copy.
    if (capturePlatform !== "android" || state !== "interrupted")
      throw Error("This recording has no usable audio");
    header.setUint32(4, payload + 36, true);
    header.setUint32(40, payload, true);
  }
  return new File(
    [bytes],
    partNumber
      ? `Device recording - Part ${partNumber}.wav`
      : "Device recording.wav",
    { type: "audio/wav" },
  );
}
