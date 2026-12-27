import { afterEach, expect, it, vi } from "vitest";
import {
  configureSpeechHost,
  speak,
  stopSpeaking,
  voiceStatus,
  speechAvailable,
} from "./speech";
afterEach(() => {
  stopSpeaking();
  configureSpeechHost(null);
});
it(
  "exposes native installed voices when Web Speech is absent and cancels a " +
    "prior utterance",
  () => {
    const say = vi.fn().mockResolvedValue(undefined),
      cancel = vi.fn();
    configureSpeechHost({
      available: () => true,
      ready: () => true,
      voices: () => [{ lang: "ja-JP", name: "Japanese", localService: true }],
      prime: () => {},
      subscribe: () => () => {},
      speak: say,
      cancel,
    });
    expect(speechAvailable()).toBe(true);
    expect(voiceStatus("ja")).toBe("ready");
    expect(voiceStatus("es")).toBe("missing");
    speak("秩序", "ja");
    expect(say).toHaveBeenCalledWith("秩序", "ja", expect.any(Function));
    speak("orden", "es");
    expect(say).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalled();
  },
);

it("credits native speech only after a confirmed start", async () => {
  const calls: {
    start: () => void;
    resolve(): void;
    reject(error: Error): void;
  }[] = [];
  configureSpeechHost({
    available: () => true,
    ready: () => true,
    voices: () => [{ lang: "ja", name: "Local", localService: true }],
    prime() {},
    subscribe: () => () => {},
    speak: (_text, _lang, start = () => {}) =>
      new Promise<void>((resolve, reject) =>
        calls.push({ start, resolve, reject }),
      ),
    cancel() {},
  });
  const started = vi.fn();
  const done = vi.fn();
  speak("雨", "ja", { onStart: started, onDone: done });
  expect(started).not.toHaveBeenCalled();
  calls[0].reject(Error("Engine unavailable"));
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(started).not.toHaveBeenCalled();

  speak("風", "ja", { onStart: started });
  speak("雪", "ja", { onStart: started });
  calls[1].start();
  calls[1].resolve();
  await Promise.resolve();
  expect(started).not.toHaveBeenCalled();
  calls[2].start();
  calls[2].start();
  calls[2].resolve();
  await Promise.resolve();
  expect(started).toHaveBeenCalledOnce();
});
