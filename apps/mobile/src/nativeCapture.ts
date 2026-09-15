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
export const captureAvailable = Capacitor.getPlatform() === "android";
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
): Promise<File> {
  const { url } = await capture.audio({ owner, id });
  signal.throwIfAborted();
  const response = await fetch(Capacitor.convertFileSrc(url), { signal });
  if (!response.ok) throw Error("This recording could not be opened");
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  if (bytes.byteLength <= 44 || bytes.byteLength > 19_200_044)
    throw Error("This recording has no usable audio");
  return new File([bytes], partNumber ? `Device recording - Part ${partNumber}.wav` : "Device recording.wav", { type: "audio/wav" });
}
