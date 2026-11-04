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

  let settled = false;
  let onStopped: (() => void) | null = null;
  recorder.onstop = () => {
    onStopped?.();
  };

  // Idempotent: the cap and the caller's `stop()` can both reach it, and
  // stopping tracks twice would be harmless but stopping them zero times is
  // the bug this whole mechanism exists to prevent.
  const finish = () => {
    if (settled) return;
    settled = true;
    clearT(cap);
    stopTracks();
  };

  // The cap RELEASES the microphone, it does not merely stop the recorder.
  // Halting the recorder alone would leave the indicator lit until the caller
  // got round to collecting the clip — and if the caller never does (a held
  // button, a crashed view), that is forever.
  const cap = setT(() => {
    if (recorder.state !== "inactive") recorder.stop();
    finish();
  }, deps.maxMs ?? DEFAULT_MAX_MS);

  try {
    recorder.start();
  } catch (e) {
    // The stream is open; a recorder that will not start must not leave it
    // lit with nothing recording.
    finish();
    throw new MicError(`Could not start recording: ${String(e)}`, "failed");
  }

  return {
    stop() {
      return new Promise<Blob>((resolve) => {
        const done = () => {
          finish();
          resolve(
            new Blob(chunks, { type: recorder.mimeType || "audio/webm" }),
          );
        };
        if (recorder.state === "inactive") {
          done();
          return;
        }
        onStopped = done;
        recorder.stop();
      });
    },
    abort() {
      finish();
      if (recorder.state !== "inactive") recorder.stop();
      chunks.length = 0;
    },
  };
}
