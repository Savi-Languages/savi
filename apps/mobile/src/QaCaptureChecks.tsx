import NativeCapturePanel from "./NativeCapturePanel";
import { capture } from "./nativeCapture";
import { useState } from "react";
import { registerPlugin, Capacitor } from "@capacitor/core";
import { setAppLang } from "../../../packages/ui/src/lib/appLang";
export function CaptureChecks() {
  const [captureCheck, setCaptureCheck] = useState("");
  async function iosRecordingFixture() {
    try {
      setCaptureCheck("Preparing original local recording fixture");
      const plugin = registerPlugin<{
        qaFixture(input: { owner: string }): Promise<{ durationMs: number }>;
      }>("SaviCapture");
      const result = await plugin.qaFixture({ owner: "dev:mobile-qa" });
      setCaptureCheck(
        `PASS: original local recording fixture · ${result.durationMs}ms · ` +
          `not a cross-app capture test`,
      );
    } catch (e) {
      setCaptureCheck("FAIL: " + String(e));
    }
  }
  async function startSegmentCapture() {
    try {
      setCaptureCheck("Opening consent for 10-second fixture parts");
      const options = { owner: "dev:mobile-qa", qaPartSeconds: 10 };
      await capture.start(options);
      setCaptureCheck(
        "Started accelerated capture. Play the original background sample, " +
          "then stop after 30 seconds.",
      );
    } catch (e) {
      setCaptureCheck("FAIL: " + String(e));
    }
  }
  async function checkCaptureSegments() {
    try {
      const state = await capture.status({ owner: "dev:mobile-qa" });
      if (state.recording)
        throw Error("Stop capture before checking all parts");
      const latest = state.entries.find((e) => e.sessionId);
      if (!latest) throw Error("No segmented session found");
      const parts = state.entries
        .filter((e) => e.sessionId === latest.sessionId)
        .sort((a, b) => a.partNumber! - b.partNumber!);
      if (parts.length < 3) throw Error("Record at least three parts");
      let total = 0,
        audible = 0;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part.partNumber !== i + 1) throw Error("Part numbering has a gap");
        const { url } = await capture.audio({
          owner: "dev:mobile-qa",
          id: part.id,
        });
        const data = await (
          await fetch(Capacitor.convertFileSrc(url))
        ).arrayBuffer();
        const wav = new DataView(data),
          bytes = wav.getUint32(40, true);
        if (bytes !== data.byteLength - 44 || bytes > 320000 || !bytes)
          throw Error("Invalid part WAV size");
        if (i < parts.length - 1 && bytes !== 320000)
          throw Error("A completed part is short");
        if (part.durationMs !== Math.floor(bytes / 32))
          throw Error("Part duration does not match PCM");
        let energy = 0;
        for (let n = 44; n < data.byteLength; n += 2)
          energy += Math.pow(wav.getInt16(n, true) / 32768, 2);
        if (Math.sqrt(energy / (bytes / 2)) >= 0.0001) audible++;
        total += bytes / 32;
      }
      if (audible < 2)
        throw Error("At least two parts must contain the original audio");
      setCaptureCheck(
        `PASS: ${parts.length} numbered parts, ${total} ms exact PCM, ` +
          `${audible} audible parts, one session`,
      );
    } catch (e) {
      setCaptureCheck("FAIL: " + String(e));
    }
  }
  async function checkCaptureOwner() {
    try {
      const before = await capture.status({ owner: "dev:mobile-qa" });
      if (!before.recording) throw Error("Start an isolated recording first");
      const previous = before.entries.find((e) => e.state === "recording");
      if (!previous) throw Error("Recording did not start");
      await capture.selectOwner({ owner: "dev:other-capture-qa" });
      const other = await capture.status({ owner: "dev:other-capture-qa" });
      if (other.recording || other.entries.length)
        throw Error("Other account could see a recording");
      let rejected = false;
      try {
        await capture.audio({ owner: "dev:other-capture-qa", id: previous.id });
      } catch {
        rejected = true;
      }
      if (!rejected) throw Error("Other account could open audio");
      await capture.selectOwner({ owner: "dev:mobile-qa" });
      const deadline = Date.now() + 10000;
      while ((await capture.status({ owner: "dev:mobile-qa" })).recording) {
        if (Date.now() > deadline)
          throw Error("Recording did not stop on account change");
        await new Promise((r) => setTimeout(r, 100));
      }
      setCaptureCheck(
        "PASS: account change stopped recording and isolated its audio",
      );
    } catch (e) {
      setCaptureCheck("FAIL: " + String(e));
    } finally {
      await capture.selectOwner({ owner: "dev:mobile-qa" });
    }
  }

  return (
    <section className="p-3 space-y-3 native-checks">
      <p role="status">{captureCheck}</p>
      <button onClick={() => setAppLang("en")}>
        Prepare device capture QA
      </button>
      {Capacitor.getPlatform() === "ios" ? (
        <button onClick={() => void iosRecordingFixture()}>
          Prepare iOS local recording fixture
        </button>
      ) : (
        <button onClick={() => void startSegmentCapture()}>
          Start 10-second capture parts
        </button>
      )}
      <button onClick={() => void checkCaptureSegments()}>
        Verify capture parts
      </button>
      <NativeCapturePanel owner="dev:mobile-qa" />
      <button onClick={() => void checkCaptureOwner()}>
        Check capture account isolation
      </button>
    </section>
  );
}
