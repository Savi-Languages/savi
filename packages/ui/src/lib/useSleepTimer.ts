import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** One timer per mounted player. Elapsed time includes pauses and buffering;
 * media position and playback speed never move the wall-clock deadline. */
export function useSleepTimer(audioRef: RefObject<HTMLAudioElement | null>) {
  const deadlineRef = useRef<number | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [message, setMessage] = useState("");

  const clear = useCallback(() => {
    deadlineRef.current = null;
    setDeadline(null);
    setRemainingSeconds(0);
  }, []);

  const sample = useCallback(() => {
    if (deadlineRef.current === null) return;
    const remaining = deadlineRef.current - Date.now();
    if (remaining <= 0) {
      // Disarm before pause dispatches more media events. A later, deliberate
      // play starts normally, without an expired timer pausing it again.
      clear();
      audioRef.current?.pause();
      setMessage("Sleep timer finished. Playback paused.");
    } else {
      setRemainingSeconds(Math.ceil(remaining / 1000));
    }
  }, [audioRef, clear]);

  const start = useCallback((minutes: number) => {
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 90) return;
    const next = Date.now() + minutes * 60_000;
    deadlineRef.current = next;
    setDeadline(next);
    setRemainingSeconds(Math.ceil(minutes * 60));
    setMessage(`Playback will pause in ${minutes} minutes.`);
  }, []);

  const cancel = useCallback(() => {
    clear();
    setMessage("Sleep timer cancelled.");
  }, [clear]);

  useEffect(() => {
    if (deadline === null) return;
    const timeout = window.setTimeout(sample, Math.max(0, deadline - Date.now()));
    const interval = window.setInterval(sample, 1000);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [deadline, sample]);

  useEffect(() => {
    const audio = audioRef.current;
    const ended = () => { clear(); setMessage(""); };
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
      audio?.removeEventListener("timeupdate", sample);
      audio?.removeEventListener("play", sample);
      audio?.removeEventListener("ended", ended);
      document.removeEventListener("visibilitychange", sample);
      window.removeEventListener("pageshow", sample);
      window.removeEventListener("focus", sample);
    };
  }, [audioRef, clear, sample]);

  return { active: deadline !== null, remainingSeconds, message, start, cancel };
}
