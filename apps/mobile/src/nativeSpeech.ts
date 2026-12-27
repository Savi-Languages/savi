import { registerPlugin } from "@capacitor/core";
import type {
  SpeechHost,
  VoiceLike,
} from "../../../packages/ui/src/lib/speech";
const plugin = registerPlugin<{
  voices(): Promise<{ voices: VoiceLike[] }>;
  speak(options: { text: string; lang: string }): Promise<void>;
  stop(): Promise<void>;
}>("SaviSpeech");
let voices: VoiceLike[] = [],
  ready = false,
  pending: Promise<void> | null = null;
const listeners = new Set<() => void>();
function prime() {
  if (pending) return;
  pending = plugin
    .voices()
    .then((result) => {
      voices = result.voices;
      ready = true;
    })
    .catch(() => {
      voices = [];
      ready = true;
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
  speak: (text, lang) => plugin.speak({ text, lang }),
  cancel: () => {
    void plugin.stop().catch(() => {});
  },
};
