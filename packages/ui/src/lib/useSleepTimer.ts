import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

// Capacitor's playback adapter implements this optional seam. The native
// engine must own the stop deadline when the phone suspends the WebView.
type SleepAudio = HTMLAudioElement & {
  setSleepDeadline?: (epochMs: number | null) => void;
  retainedSleepDeadline?: () => number | null | undefined;
};

/** One timer per mounted player. Elapsed time includes pauses and buffering;
 * media position and playback speed never move the wall-clock deadline. */
export function useSleepTimer(
  audioRef: RefObject<HTMLAudioElement | null>,
  onExpire?: () => void,
  ownsPlayback = true,
  queueLoading = false,
) {
  const deadlineRef = useRef<number | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [message, setMessage] = useState("");

  const clear = useCallback(() => {
    deadlineRef.current = null;
    (audioRef.current as SleepAudio | null)?.setSleepDeadline?.(null);
    setDeadline(null);
    setRemainingSeconds(0);
  }, [audioRef]);

  const expireIfDue = useCallback(() => {
    if (deadlineRef.current === null || deadlineRef.current > Date.now())
      return false;
    // Disarm before pause dispatches more media events. A later, deliberate
    // play starts normally, without an expired timer pausing it again.
    clear();
    onExpire?.();
    audioRef.current?.pause();
    setMessage("Sleep timer finished. Playback paused.");
    return true;
  }, [audioRef, clear, onExpire]);

  const sample = useCallback(() => {
    if (expireIfDue() || deadlineRef.current === null) return;
    setRemainingSeconds(Math.ceil((deadlineRef.current - Date.now()) / 1000));
  }, [expireIfDue]);

  const start = useCallback(
    (minutes: number) => {
      if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 90) return;
      const next = Date.now() + minutes * 60_000;
      deadlineRef.current = next;
      (audioRef.current as SleepAudio | null)?.setSleepDeadline?.(next);
      setDeadline(next);
      setRemainingSeconds(Math.ceil(minutes * 60));
      setMessage(`Playback will pause in ${minutes} minutes.`);
    },
    [audioRef],
  );

  const cancel = useCallback(() => {
    clear();
    setMessage("Sleep timer cancelled.");
  }, [clear]);

  const beforePlay = useCallback(() => {
    if (deadlineRef.current !== null && deadlineRef.current <= Date.now()) {
      // This play event represents a new user decision after the old native
      // deadline fired. Disarm the stale deadline without immediately undoing
      // the deliberate restart.
      clear();
      setMessage("");
    }
  }, [clear]);

  useEffect(() => {
    if (!ownsPlayback || deadline === null) return;
    const timeout = window.setTimeout(
      sample,
      Math.max(0, deadline - Date.now()),
    );
    const interval = window.setInterval(sample, 1000);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [deadline, ownsPlayback, sample]);

  useEffect(() => {
    if (!ownsPlayback) return;
    const audio = audioRef.current as SleepAudio | null;
    const retained = () => audio?.retainedSleepDeadline?.() !== undefined;
    const inherited = audio?.retainedSleepDeadline?.();
    if (inherited != null && inherited > Date.now()) {
      deadlineRef.current = inherited;
      setDeadline(inherited);
      setRemainingSeconds(Math.ceil((inherited - Date.now()) / 1000));
    }
    const ended = () => {
      // A retained episode player is about to hand off to its successor. Its
      // wall-clock timer belongs to that listening session, not this view.
      // A completion waiting for library data can still start another track.
      if (!retained() && !queueLoading) {
        clear();
        setMessage("");
      }
    };
    // Background browsers may throttle JS timers. Also check the deadline on
    // media events and page restoration, as the engagement clock already does.
    // A fully suspended browser can only pause once it delivers an event again.
    audio?.addEventListener("timeupdate", sample);
    audio?.addEventListener("play", sample);
    audio?.addEventListener("ended", ended);
    document.addEventListener("visibilitychange", sample);
    window.addEventListener("pageshow", sample);
    window.addEventListener("focus", sample);
    return () => {
      if (!retained()) audio?.setSleepDeadline?.(null);
      audio?.removeEventListener("timeupdate", sample);
      audio?.removeEventListener("play", sample);
      audio?.removeEventListener("ended", ended);
      document.removeEventListener("visibilitychange", sample);
      window.removeEventListener("pageshow", sample);
      window.removeEventListener("focus", sample);
    };
  }, [audioRef, clear, ownsPlayback, queueLoading, sample]);

  return {
    beforePlay,
    expireIfDue,
    active: deadline !== null,
    remainingSeconds,
    message,
    start,
    cancel,
  };
}
