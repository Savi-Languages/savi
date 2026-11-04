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
    expect(say).toHaveBeenCalledWith("秩序", "ja");
    speak("orden", "es");
    expect(say).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalled();
  },
);
