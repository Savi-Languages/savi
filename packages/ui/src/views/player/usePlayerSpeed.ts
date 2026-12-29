import { useEffect, useState } from "react";
const SPEED_KEY = "savi.speed";
export const SPEEDS = [0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
function storedSpeed(): number {
  try {
    const v = parseFloat(localStorage.getItem(SPEED_KEY) ?? "1");
    return SPEEDS.includes(v) ? v : 1;
  } catch {
    return 1;
  }
}
export function usePlayerSpeed(
  audioRef: React.RefObject<HTMLAudioElement | null>,
) {
  const [speed, setSpeed] = useState(storedSpeed);
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = speed;
    try {
      localStorage.setItem(SPEED_KEY, String(speed));
    } catch {
      // private-mode storage failure is fine — speed just won't persist
    }
  }, [speed]);
  const cycleSpeed = () =>
    setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]);
  return { speed, setSpeed, cycleSpeed };
}
