import { EngagementClock } from "@savi/shared/engagement-clock";
import { queue } from "./instances";
import type { Clip } from "./offlineMix";
import { holdSelfAudio } from "./selfAudio";
import type { EngagementSessionPayload } from "./types";

// These short, bounded clips have no native episode journal. Measure just
// the audio that advanced, even on hosts that journal full episodes.
export function mixListening(
  player: HTMLAudioElement,
  clip: Clip,
  lang: string,
  onSaveFailure: () => void,
) {
  const owner = queue.currentOwner();
  const scope = queue.currentScope();
  const clock = new EngagementClock({
    foregroundKind: "relisten",
    backgroundKind: "relisten",
    maxTickDeltaMs: 0,
    minSessionMs: 1,
    onFlush(block) {
      if (!owner || !scope || !lang) return;
      const payload: EngagementSessionPayload = {
        ...block,
        id: crypto.randomUUID(),
        source: "relisten:Offline mix",
        lang,
        tzOffsetMin: -new Date().getTimezoneOffset(),
        createdAtMs: Date.now(),
      };
      // Persist locally only. The app drains the queue on reconnect.
      void queue
        .enqueue("session", payload, { id: payload.id, owner, scope })
        .catch(onSaveFailure);
    },
  });
  let release: (() => void) | undefined;
  function sample() {
    if (!release || player.seeking) return;
    if (owner !== queue.currentOwner() || scope !== queue.currentScope())
      return;
    const ms = Math.round(player.currentTime * 1000);
    if (!Number.isFinite(ms)) return;
    clock.tick(performance.now(), Date.now(), {
      playing: true,
      visible: false,
      focused: false,
      lastInteractionAt: 0,
      mediaTimeMs: Math.max(clip.start, Math.min(clip.end, ms)),
      playbackRate: player.playbackRate,
    });
  }
  function start() {
    if (release) return;
    release = holdSelfAudio();
    sample();
  }
  function stop() {
    sample();
    clock.flush();
    release?.();
    release = undefined;
  }
  function checkpoint() {
    sample();
    clock.flush();
    sample();
  }
  function seeking() {
    // The browser may already report the new target at the first event.
    clock.flush();
  }
  window.addEventListener("pagehide", checkpoint);
  player.addEventListener("seeking", seeking);
  player.addEventListener("seeked", sample);
  return {
    start,
    sample,
    stop,
    seek(ms: number) {
      sample();
      clock.flush();
      player.currentTime = ms / 1000;
      sample();
    },
    dispose() {
      stop();
      window.removeEventListener("pagehide", checkpoint);
      player.removeEventListener("seeking", seeking);
      player.removeEventListener("seeked", sample);
    },
  };
}
