// Speaking the target-language side of a flashcard (founder request).
//
// Latency is the whole design constraint: this fires the moment a card's
// target side appears, and a stall between seeing a word and hearing it makes
// the card feel broken. So — local voices only where possible (a network voice
// can take hundreds of ms on first use), the voice list is primed at mount
// rather than on the first card, and nothing here ever awaits.
//
// Web Speech is best-effort by nature: WKWebView, WebView2 and Chrome ship
// different voice sets, and some have none for a given language. Every entry
// point degrades to silence rather than throwing — the card still works.

import { holdSelfAudio } from "./selfAudio";

/** The subset of SpeechSynthesisVoice this module needs. Keeping it structural
 *  makes `pickVoice` testable in Node, which has no Web Speech at all. */
export interface VoiceLike {
  lang: string;
  name: string;
  localService: boolean;
  default?: boolean;
}

export interface SpeechHost {
  available(): boolean;
  ready(): boolean;
  voices(): VoiceLike[];
  prime(): void;
  subscribe(cb: () => void): () => void;
  speak(text: string, lang: string, onStart?: () => void): Promise<void>;
  cancel(): void;
}
let host: SpeechHost | null = null;
let speechGeneration = 0;
let finishCurrent: (() => void) | null = null;
export function configureSpeechHost(next: SpeechHost | null): void {
  stopSpeaking();
  host = next;
}

function speech(): SpeechSynthesis | null {
  if (typeof window === "undefined") return null;
  return window.speechSynthesis ?? null;
}

/** Is speech available at all? Drives whether the replay button renders. */
export function speechAvailable(): boolean {
  if (host) return host.available();
  return (
    speech() !== null && typeof window.SpeechSynthesisUtterance === "function"
  );
}

/**
 * Best voice for `lang`, or `null` to let the platform choose from
 * `utterance.lang`.
 *
 * Ranked by: exact locale match over bare-language match; **local over
 * network** (the latency rule above); then the platform default. A bare "es"
 * request happily takes "es-MX" — a regional accent is a far better outcome
 * than silence, and the dogfooding languages are exactly the ones where the
 * generic tag is rarely present.
 */
export function pickVoice(
  voices: readonly VoiceLike[],
  lang: string,
): VoiceLike | null {
  const want = (lang ?? "").trim().toLowerCase();
  if (want === "") return null;
  const base = want.split("-")[0];

  const candidates = voices.filter((v) => {
    const have = (v.lang ?? "").toLowerCase().replace("_", "-");
    return have === want || have.split("-")[0] === base;
  });
  if (candidates.length === 0) return null;

  const score = (v: VoiceLike): number => {
    const have = (v.lang ?? "").toLowerCase().replace("_", "-");
    let n = 0;
    if (have === want) n += 4;
    if (v.localService) n += 2; // latency beats locale precision
    if (v.default) n += 1;
    return n;
  };
  return candidates.reduce(
    (best, v) => (score(v) > score(best) ? v : best),
    candidates[0],
  );
}

/**
 * Whether this platform can actually say `lang`.
 *
 * `"unknown"` is NOT a synonym for `"missing"`: Chrome and WebView2 populate
 * the voice list asynchronously and return `[]` until they do, so treating an
 * empty list as absence would flash "no voice installed" on every boot.
 */
export type VoiceStatus = "ready" | "missing" | "unknown";

export function voiceStatus(lang: string): VoiceStatus {
  if (host)
    return !lang.trim() || !host.ready()
      ? "unknown"
      : pickVoice(host.voices(), lang)
        ? "ready"
        : "missing";
  const s = speech();
  if (!s || !speechAvailable() || !(lang ?? "").trim()) return "unknown";
  const voices = s.getVoices() as unknown as VoiceLike[];
  if (voices.length === 0) return "unknown";
  return pickVoice(voices, lang) ? "ready" : "missing";
}

/**
 * Re-run `cb` when the platform's voice list changes. Returns an unsubscribe.
 */
export function onVoicesChanged(cb: () => void): () => void {
  if (host) return host.subscribe(cb);
  const s = speech();
  if (!s || typeof s.addEventListener !== "function") return () => {};
  s.addEventListener("voiceschanged", cb);
  return () => s.removeEventListener("voiceschanged", cb);
}

/**
 * Warm the voice list.
 *
 * Chrome populates voices asynchronously and returns `[]` on the first call,
 * so without this the first card of a session is the one that goes silent —
 * the worst possible one to lose.
 */
export function primeVoices(): void {
  if (host) {
    host.prime();
    return;
  }
  const s = speech();
  if (!s) return;
  s.getVoices();
  if (typeof s.addEventListener === "function") {
    s.addEventListener("voiceschanged", () => s.getVoices(), { once: true });
  }
}

/** Release for the utterance currently sounding, if any. Module-level because
 *  `speak` cancels whatever came before it: at most one is ever audible. */
let releaseHold: (() => void) | null = null;

function endHold(): void {
  releaseHold?.();
  releaseHold = null;
}

/**
 * Speak `text` in `lang`. Fire-and-forget; never throws.
 *
 * Cancels anything in flight first: rating a card fast enough to outrun the
 * previous utterance should hear the NEW word, not queue behind the old one.
 *
 * Also tells the daemon we are audible, so ambient capture doesn't transcribe
 * our own voice back in as exposure of the word being reviewed — bracketed by
 * the utterance's own events, with `error`/`end` covering the cases where it
 * never sounds at all (no voice, muted, cancelled).
 */
/** Per-utterance voice shaping (SV-10).
 *
 *  A scene can have several characters, and on most platforms there is exactly
 *  one voice for a given language — so telling them apart has to come from
 *  pitch and rate. Optional and additive: every existing caller is unchanged.
 */
export interface SpeakOptions {
  /** Prefer this specific voice by name, when the platform has it. */
  voiceName?: string;
  /** 0–2, default 1. */
  pitch?: number;
  /** 0.1–10, default 1. */
  rate?: number;
  /**
   * Called once when this utterance stops mattering — it finished, it errored,
   * it was cancelled, or it never sounded at all (no voice, no Web Speech, a
   * webview that threw). SV-10 gates the end-of-scene debrief on it, so
   * "never called" is not a tolerable outcome: it would strand the learner in
   * a finished scene. Every exit path below signals, and it fires at most once.
   */
  onDone?(): void;
  /**
   * Called when the utterance actually starts sounding, and never otherwise:
   * not with no voice for the language, not without Web Speech, not for a
   * line dropped from the queue. What scene practice records as HEARD has to
   * be what was heard, so it records from here.
   */
  onStart?(): void;
}

export function speak(
  text: string,
  lang: string,
  options?: SpeakOptions,
): void {
  stopSpeaking();
  const generation = speechGeneration;
  let finished = false;
  let started = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (generation === speechGeneration) {
      finishCurrent = null;
      endHold();
    }
    options?.onDone?.();
  };
  const start = () => {
    if (started || finished || generation !== speechGeneration) return;
    started = true;
    options?.onStart?.();
  };
  finishCurrent = finish;
  try {
    if (host) {
      if (
        !text.trim() ||
        !host.available() ||
        voiceStatus(lang) === "missing"
      ) {
        finish();
        return;
      }
      releaseHold = holdSelfAudio();
      void host.speak(text, lang, start).then(finish, finish);
      return;
    }
    const s = speech();
    if (!s || !text.trim() || !speechAvailable()) {
      finish();
      return;
    }
    // Refuse rather than mispronounce. With no voice for the target language
    // the platform falls back to its DEFAULT one — on a stock Windows install
    // that is US English, which then reads Spanish with English phonics. For a
    // language app that is worse than silence: the learner is being taught the
    // wrong pronunciation, confidently. `voiceStatus` distinguishes this from a
    // list that has merely not loaded yet, which must still be attempted.
    if (voiceStatus(lang) === "missing") {
      finish();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    const available = s.getVoices() as unknown as VoiceLike[];
    const named = options?.voiceName
      ? available.find((v) => v.name === options.voiceName)
      : undefined;
    const voice = named ?? pickVoice(available, lang);
    if (voice) {
      // The picked voice is one of the real objects from getVoices().
      utterance.voice = voice as unknown as SpeechSynthesisVoice;
    }
    // Clamped rather than trusted: a rate of 0 is silence and the spec throws
    // outside its range, which would take the whole beat down with it.
    if (options?.pitch !== undefined) {
      utterance.pitch = Math.min(2, Math.max(0, options.pitch));
    }
    if (options?.rate !== undefined) {
      utterance.rate = Math.min(4, Math.max(0.5, options.rate));
    }
    // Held from `speak` rather than from `onstart`: the gap before speech
    // actually begins is when the tap is listening and we are about to talk.
    releaseHold = holdSelfAudio();
    utterance.onstart = start;
    utterance.onend = finish;
    utterance.onerror = finish;
    s.speak(utterance);
  } catch {
    // A webview with a hostile/partial implementation must not break the card.
    finish();
  }
}

/** Stop any in-flight speech (leaving the reviewer, unmount). */
export function stopSpeaking(): void {
  speechGeneration++;
  const finish = finishCurrent;
  finishCurrent = null;
  try {
    host?.cancel();
    speech()?.cancel();
  } catch {
    /* nothing to stop */
  } finally {
    // Unconditional: a webview that threw on cancel still owes the release,
    // and a stuck hold would suppress ambient for its full 15 s.
    endHold();
    finish?.();
  }
}
