// Push-to-talk recording for scene practice (SV-10).
//
// A thin wrapper over MediaRecorder, with its browser dependencies INJECTED —
// which is the only way any of this is testable in a node environment, and
// which also makes the awkward parts (mime negotiation, the duration cap, and
// above all track cleanup) assertable rather than hopeful.
//
// The failure users actually notice is not a dropped clip: it is a microphone
// indicator that never goes out. So every exit path — stop, abort, error,
// timeout — stops the stream's tracks, and there is a test for each.

export interface RecorderDeps {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  /** `MediaRecorder`, injected so tests need no browser. */
  Recorder: typeof MediaRecorder;
  isTypeSupported(type: string): boolean;
  /** Hard cap. A held button that is never released must not record forever. */
  maxMs?: number;
  /** The duration cap or device ended capture before the caller did. */
  onEnded?(): void;
  setTimeout?(fn: () => void, ms: number): number;
  clearTimeout?(handle: number): void;
}

/** Preferred container order.
 *
 *  Opus in WebM everywhere it exists; MP4/AAC for WebKit, which supports
 *  neither WebM nor Opus in MediaRecorder. Both providers accept both. */
export const MIME_PREFERENCES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];

export const DEFAULT_MAX_MS = 60_000;

export function pickMimeType(
  isSupported: (t: string) => boolean,
): string | undefined {
  for (const t of MIME_PREFERENCES) {
    if (isSupported(t)) return t;
  }
  // `undefined` lets the browser choose. Better than forcing a type it has
  // already said it cannot produce.
  return undefined;
}

export interface Recording {
  /** Stop and return what was captured. */
  stop(): Promise<Blob>;
  /** Throw the clip away and release the microphone. */
  abort(): void;
}

export class MicError extends Error {
  constructor(
    message: string,
    /** `denied` is the one worth handling differently: it is a decision, not
     *  a fault, and re-prompting will not change it. */
    readonly reason: "denied" | "unsupported" | "failed",
  ) {
    super(message);
    this.name = "MicError";
  }
}

/** Start recording. Resolves once the microphone is actually live. */
export async function startRecording(deps: RecorderDeps): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await deps.getUserMedia({ audio: true });
  } catch (e) {
    const name = (e as { name?: string })?.name ?? "";
    // NotAllowedError is a refusal; SecurityError is the same in disguise on
    // an insecure origin.
    const denied = name === "NotAllowedError" || name === "SecurityError";
    throw new MicError(
      denied
        ? "Microphone permission was declined."
        : "Could not open the microphone.",
      denied ? "denied" : "failed",
    );
  }

  const stopTracks = () => {
    for (const track of stream.getTracks()) track.stop();
  };

  let recorder: MediaRecorder;
  try {
    const mimeType = pickMimeType(deps.isTypeSupported);
    recorder = new deps.Recorder(stream, mimeType ? { mimeType } : undefined);
  } catch (e) {
    // The microphone is already open at this point, so failing to construct
    // the recorder must not leave it that way.
    stopTracks();
    throw new MicError(
      `Recording is not supported here: ${String(e)}`,
      "unsupported",
    );
  }

  const chunks: Blob[] = [];
  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };

  const setT =
    deps.setTimeout ??
    ((fn: () => void, ms: number) => window.setTimeout(fn, ms));
  const clearT = deps.clearTimeout ?? ((h: number) => window.clearTimeout(h));

  // The encoder may deliver its final data well after the mic has stopped.
  // One result covers the duration cap, the stop button and repeated releases.
  let released = false;
  let stopping = false;
  let complete = false;
  let collected = false;
  let deadline: number | undefined;
  let clip: Blob | null = null;
  let resolve!: () => void;
  const result = new Promise<void>((done) => {
    resolve = done;
  });

  function release() {
    if (released) return;
    released = true;
    clearT(cap);
    stopTracks();
    if (!collected) deps.onEnded?.();
  }

  function finish(keep: boolean) {
    if (complete) return;
    complete = true;
    if (deadline !== undefined) clearT(deadline);
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
    const type = recorder.mimeType || "audio/webm";
    if (keep) clip = new Blob(chunks, { type });
    chunks.length = 0;
    resolve();
    release();
  }

  function stopRecorder() {
    if (stopping || complete) return;
    stopping = true;
    // A broken encoder may never send its final stop event.
    deadline = setT(() => finish(false), 4000);
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {
      finish(false);
    } finally {
      release();
    }
  }

  recorder.onstop = () => finish(true);
  recorder.onerror = () => finish(false);
  const cap = setT(stopRecorder, deps.maxMs ?? DEFAULT_MAX_MS);
  try {
    recorder.start();
  } catch (e) {
    collected = true;
    finish(false);
    throw new MicError(`Could not start recording: ${String(e)}`, "failed");
  }

  return {
    async stop() {
      collected = true;
      stopRecorder();
      await result;
      if (!clip) throw new MicError("Could not finish recording.", "failed");
      return clip;
    },
    abort() {
      // An automatic stop may already have produced an uncollected clip.
      clip = null;
      if (complete) return;
      collected = true;
      finish(false);
      try {
        if (!stopping && recorder.state !== "inactive") recorder.stop();
      } catch {
        // Tracks are already closed and delayed output cannot be collected.
      }
    },
  };
}
