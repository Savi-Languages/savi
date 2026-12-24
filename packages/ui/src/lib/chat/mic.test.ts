import { describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_MS, MicError, pickMimeType, startRecording } from "./mic";
import type { RecorderDeps } from "./mic";

/** A MediaRecorder stand-in with the surface `startRecording` actually uses. */
class FakeRecorder {
  static constructedWith: unknown;
  state: "inactive" | "recording" = "recording";
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(_stream: unknown, options?: { mimeType?: string }) {
    FakeRecorder.constructedWith = options;
    this.mimeType = options?.mimeType ?? "audio/webm";
  }
  start() {}
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["chunk"]) });
    this.onstop?.();
  }
}

function deps(over: Partial<RecorderDeps> = {}) {
  const stopped: string[] = [];
  const track = { stop: () => stopped.push("stopped") };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const d: RecorderDeps = {
    getUserMedia: async () => stream,
    Recorder: FakeRecorder as unknown as typeof MediaRecorder,
    isTypeSupported: (t) => t === "audio/webm;codecs=opus",
    setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (h) => clearTimeout(h),
    ...over,
  };
  return { deps: d, stopped };
}

describe("pickMimeType", () => {
  it("prefers opus in webm", () => {
    expect(pickMimeType((t) => t.startsWith("audio/webm"))).toBe(
      "audio/webm;codecs=opus",
    );
  });

  it("falls back to mp4 for WebKit, which has neither webm nor opus", () => {
    expect(pickMimeType((t) => t === "audio/mp4")).toBe("audio/mp4");
  });

  it(
    "returns undefined rather than " + "forcing a type the browser rejected",
    () => {
      expect(pickMimeType(() => false)).toBeUndefined();
    },
  );
});

describe("startRecording", () => {
  it("records and returns a blob", async () => {
    const { deps: d } = deps();
    const rec = await startRecording(d);
    const blob = await rec.stop();
    expect(blob.size).toBeGreaterThan(0);
  });

  it("releases the microphone when stopped", async () => {
    // The failure users actually notice is an indicator that never goes out.
    const { deps: d, stopped } = deps();
    const rec = await startRecording(d);
    await rec.stop();
    expect(stopped).toHaveLength(1);
  });

  it("releases the microphone when aborted", async () => {
    const { deps: d, stopped } = deps();
    const rec = await startRecording(d);
    rec.abort();
    expect(stopped).toHaveLength(1);
  });

  it(
    "releases the microphone when the " + "recorder cannot be constructed",
    async () => {
      // getUserMedia has already succeeded here, so the mic is live; failing to
      // build the recorder must not leave it that way.
      const { deps: d, stopped } = deps({
        Recorder: class {
          constructor() {
            throw new Error("nope");
          }
        } as unknown as typeof MediaRecorder,
      });
      await expect(startRecording(d)).rejects.toThrow(MicError);
      expect(stopped).toHaveLength(1);
    },
  );

  it("stops itself at the duration cap", async () => {
    vi.useFakeTimers();
    try {
      const { deps: d, stopped } = deps({ maxMs: 1000 });
      await startRecording(d);
      vi.advanceTimersByTime(1001);
      expect(stopped).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("has a cap even when the caller names none", () => {
    // A held button that is never released must not record forever.
    expect(DEFAULT_MAX_MS).toBeGreaterThan(0);
    expect(DEFAULT_MAX_MS).toBeLessThanOrEqual(120_000);
  });

  it("reports a declined permission as a decision, not a fault", async () => {
    const { deps: d } = deps({
      getUserMedia: async () => {
        throw Object.assign(new Error("no"), { name: "NotAllowedError" });
      },
    });
    await expect(startRecording(d)).rejects.toMatchObject({ reason: "denied" });
  });

  it("treats an insecure origin the same as a refusal", async () => {
    const { deps: d } = deps({
      getUserMedia: async () => {
        throw Object.assign(new Error("no"), { name: "SecurityError" });
      },
    });
    await expect(startRecording(d)).rejects.toMatchObject({ reason: "denied" });
  });

  it("reports any other failure as failed, not denied", async () => {
    const { deps: d } = deps({
      getUserMedia: async () => {
        throw Object.assign(new Error("boom"), { name: "NotFoundError" });
      },
    });
    await expect(startRecording(d)).rejects.toMatchObject({ reason: "failed" });
  });

  it("passes the negotiated mime type to the recorder", async () => {
    const { deps: d } = deps();
    await startRecording(d);
    expect(FakeRecorder.constructedWith).toEqual({
      mimeType: "audio/webm;codecs=opus",
    });
  });
});

describe("a recorder that will not start", () => {
  it("releases the microphone it already opened", async () => {
    class Broken extends FakeRecorder {
      start() {
        throw new Error("NotSupportedError");
      }
    }
    const { deps: d, stopped } = deps({
      Recorder: Broken as unknown as typeof MediaRecorder,
    });
    await expect(startRecording(d)).rejects.toBeInstanceOf(MicError);
    expect(stopped).toEqual(["stopped"]);
  });
});
