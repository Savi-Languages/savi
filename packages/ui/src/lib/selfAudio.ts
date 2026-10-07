// Telling the daemon when Savi itself is making sound (SV-40).
//
// The tap hears whatever comes out of the speakers, including us: the reviewer
// speaks each card's target side aloud, and the re-listen player is audio by
// definition. Ambient capture used to transcribe that back in as "exposure" —
// the app grading itself on the very word it had just pronounced.
//
// The daemon can exclude our own PROCESS (see `tap::ProcessOwner`) — macOS by
// responsible process, Windows by parent-process chain — but that attribution
// is per-platform and can be unavailable on either. This is the belt to that
// pair of suspenders, and it needs the webview's help for a simple reason: Web
// Speech synthesis happens entirely inside the page. No request, no file,
// nothing the daemon could observe. So we say so.
//
// Contract: `true` when a sound starts, repeated every few seconds while it
// lasts, `false` when it stops. The repeat is what makes a crashed or killed
// webview recover — the daemon's hold is a deadline, so ambient comes back on
// its own instead of staying suppressed forever.

import { daemonApi } from "./instances";

/** How often to re-assert an ongoing sound. Comfortably inside the daemon's
 *  15 s hold (`SELF_AUDIO_GRACE_MS`), so a missed ping is survivable. */
const PING_MS = 5_000;

export interface SelfAudioOptions {
  /** Report to the daemon. Rejections are swallowed by the caller. */
  post(playing: boolean): Promise<unknown>;
  pingMs?: number;
}

/**
 * Counts overlapping sounds and reports the transitions.
 *
 * Counted rather than boolean because two consumers legitimately overlap — a
 * card spoken while the player runs — and whichever ends first must not
 * un-suppress ambient while the other is still audible.
 */
export class SelfAudioReporter {
  private holders = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: SelfAudioOptions) {}

  /** Declare a sound in progress. Returns its release, safe to call twice. */
  hold(): () => void {
    this.holders += 1;
    if (this.holders === 1) {
      this.report(true);
      this.timer = setInterval(
        () => this.report(true),
        this.opts.pingMs ?? PING_MS,
      );
    }
    let released = false;
    return () => {
      // an effect cleanup and an audio event can both fire
      if (released) return;
      released = true;
      this.holders -= 1;
      if (this.holders === 0) {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
        this.report(false);
      }
    };
  }

  private report(playing: boolean): void {
    // Best effort by design: the web host has no daemon at all, and the
    // desktop one can be down. Never throw into a card or a player.
    void Promise.resolve(this.opts.post(playing)).catch(() => {});
  }
}

/** The app-wide reporter, pointed at the local daemon. */
export const selfAudio = new SelfAudioReporter({
  // Only when a daemon is actually configured. On the web host there is no
  // daemon and no ambient capture to suppress — and an unconfigured client
  // falls back to the PAGE origin, so every ping became a
  // `POST /v2/ambient/self-audio` 404 against the cloud. Harmless (rejections
  // are swallowed), but the console spam sat right next to a real playback
  // bug and got blamed for it.
  post: (playing) =>
    daemonApi.hasBaseUrl
      ? daemonApi.postJson("/v2/ambient/self-audio", { playing })
      : Promise.resolve(),
});

/** Declare Savi-produced sound in progress; call the result when it stops. */
export function holdSelfAudio(): () => void {
  return selfAudio.hold();
}
