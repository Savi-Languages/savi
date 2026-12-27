import { createContext, useContext } from "react";
import { createPortal } from "react-dom";
import Icon from "../views/Icon";
export const PlaybackDock = createContext<{
  host: HTMLElement | null;
  expand(): void;
  dismiss(): void;
  minimize(): void;
  hidden: boolean;
} | null>(null);
export function useDock() {
  return useContext(PlaybackDock);
}
export function MiniPlayer({
  title,
  playing,
  toggle,
  error,
}: {
  title: string;
  playing: boolean;
  toggle(): void;
  error?: string;
}) {
  const dock = useDock();
  if (!dock?.hidden || !dock.host) return null;
  return createPortal(
    <section aria-label="Now playing" className="coast-mini">
      <button
        type="button"
        aria-label={playing ? "Pause" : "Play"}
        onClick={toggle}
      >
        <Icon name={playing ? "pause" : "play"} />
      </button>
      <button type="button" onClick={dock.expand}>
        <strong>{title}</strong>
        <small>{error || (playing ? "Playing" : "Paused")}</small>
      </button>
      <button type="button" aria-label="Close player" onClick={dock.dismiss}>
        <Icon name="x" />
      </button>
    </section>,
    dock.host,
  );
}
