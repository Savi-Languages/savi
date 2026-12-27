import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type {
  SpeechHost,
  VoiceLike,
} from "../../../packages/ui/src/lib/speech";
const plugin = registerPlugin<{
  voices(): Promise<{ voices: VoiceLike[] }>;
  speak(options: {
    text: string;
    lang: string;
    requestId: string;
  }): Promise<{ started?: boolean } | void>;
  addListener(
    name: "speechStarted",
    listener: (event: { requestId: string }) => void,
  ): Promise<PluginListenerHandle>;
  stop(): Promise<void>;
}>("SaviSpeech");
let voices: VoiceLike[] = [],
  ready = false,
  pending: Promise<void> | null = null;
const listeners = new Set<() => void>();
let speechRequest = 0;
function prime() {
  if (pending) return;
  pending = plugin
    .voices()
    .then((result) => {
      voices = result.voices;
      ready = true;
    })
    .catch(() => {
      // An unavailable engine can recover on the next attempt.
      ready = false;
    })
    .finally(() => {
      pending = null;
      for (const listener of listeners) listener();
    });
}
export const nativeSpeech: SpeechHost = {
  available: () => true,
  ready: () => ready,
  voices: () => voices,
  prime,
  subscribe(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  async speak(text, lang, onStart) {
    const request = ++speechRequest;
    const requestId = String(request);
    let notified = false;
    const started = () => {
      if (request !== speechRequest || notified) return;
      notified = true;
      onStart?.();
    };
    const handle = await plugin
      .addListener("speechStarted", (event) => {
        if (event.requestId === requestId) started();
      })
      .catch(() => undefined);
    try {
      if (request !== speechRequest) return;
      const result = await plugin.speak({ text, lang, requestId });
      if (result?.started) started();
    } finally {
      await handle?.remove().catch(() => {});
    }
  },
  cancel: () => {
    speechRequest++;
    void plugin.stop().catch(() => {});
  },
};
