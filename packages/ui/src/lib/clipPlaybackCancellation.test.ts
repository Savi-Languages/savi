import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { playClip } from "./clipPlayback";
class Source extends EventTarget {
  mode = "segments"; timestampOffset = 0;
  buffered = { length: 1, end: () => 3 };
  appendBuffer() { queueMicrotask(() => this.dispatchEvent(new Event("updateend"))); }
}
class Media extends EventTarget {
  readyState = "open"; source = new Source();
  addSourceBuffer() { return this.source; }
  endOfStream() {}
}
let media: Media;
let audio: HTMLAudioElement;
beforeEach(() => {
  media = new Media();
  vi.stubGlobal("MediaSource", function () { return media; });
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:clip"), revokeObjectURL: vi.fn() });
  audio = Object.assign(new EventTarget(), { src: "", currentTime: 0, play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(), load: vi.fn(), removeAttribute: vi.fn() }) as unknown as HTMLAudioElement;
});
afterEach(() => vi.unstubAllGlobals());
const clip = { init: new Uint8Array([1]), fragments: new Uint8Array([2]), fragmentStartMs: 90000 };
it("cancels a decoder wait and prevents late playback after leaving", async () => {
  const abort = new AbortController();
  const playing = playClip(clip, 91000, 92000, audio, { signal: abort.signal });
  const assertion = expect(playing).rejects.toThrow(/cancel|abort/i);
  abort.abort(); media.dispatchEvent(new Event("sourceopen"));
  await assertion;
  expect(audio.play).not.toHaveBeenCalled();
  expect(audio.removeAttribute).toHaveBeenCalledWith("src");
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
});
it("checks account ownership immediately before calling play", async () => {
  let current = true;
  const playing = playClip(clip, 91000, 92000, audio, { current: () => current });
  const assertion = expect(playing).rejects.toThrow(/cancel|abort/i);
  current = false; media.dispatchEvent(new Event("sourceopen"));
  await assertion; expect(audio.play).not.toHaveBeenCalled();
});
it("stops and detaches an already playing clip when its controller is aborted", async () => {
  const abort = new AbortController();
  const playing = playClip(clip, 91000, 92000, audio, { signal: abort.signal });
  media.dispatchEvent(new Event("sourceopen")); await playing;
  expect(audio.currentTime).toBe(1);
  abort.abort();
  expect(audio.pause).toHaveBeenCalledTimes(1);
  expect(audio.removeAttribute).toHaveBeenCalledWith("src");
});
