import { useEffect, useRef, useState } from "react";
import Icon from "./Icon";

export default function TranscriptClip({
  file,
  start,
  end,
  number,
  disabled,
  group,
}: {
  file: File;
  start: number;
  end?: number;
  number: number;
  disabled: boolean;
  group: { current: HTMLAudioElement | null };
}) {
  const player = useRef<HTMLAudioElement | null>(null);
  const [active, setActive] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (disabled) player.current?.pause();
    return () => {
      const old = player.current;
      if (!old) return;
      old.pause();
      if (group.current === old) group.current = null;
      player.current = null;
      URL.revokeObjectURL(old.src);
    };
  }, [file, disabled, group]);
  function toggle() {
    if (active) {
      player.current?.pause();
      return;
    }
    group.current?.pause();
    setError(false);
    const audio = player.current ?? new Audio(URL.createObjectURL(file));
    group.current = player.current = audio;
    audio.ontimeupdate = () => {
      if (end !== undefined && audio.currentTime * 1000 >= end) audio.pause();
    };
    audio.onpause = () => setActive(false);
    audio.onended = () => setActive(false);
    audio.currentTime = start / 1000;
    setActive(true);
    void audio.play().catch(() => {
      if (player.current === audio && group.current === audio) {
        setError(true);
        setActive(false);
      }
    });
  }
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-label={`${active ? "Pause" : "Play"} passage ${number}`}
        onClick={toggle}
      >
        <Icon name={active ? "pause" : "play"} size={16} />
      </button>
      {error && <small role="alert">Couldn’t play this clip. Try again.</small>}
    </>
  );
}
