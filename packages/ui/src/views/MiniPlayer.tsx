import { createContext, useContext } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon";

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

type CompactProps = {
  title: string;
  playing: boolean;
  toggle(): void;
  error?: string;
};

export function MiniPlayer(props: CompactProps) {
  const dock = useDock();
  if (!dock?.hidden || !dock.host) return null;
  return createPortal(
    <CompactPlayer {...props} expand={dock.expand} dismiss={dock.dismiss} />,
    dock.host,
  );
}

export function CompactPlayer({
  title,
  playing,
  toggle,
  error,
  expand,
  dismiss,
  subtitle,
  blocked,
  expandLabel,
  closeLabel = "Close player",
}: CompactProps & {
  expand?: () => void;
  dismiss(): void;
  subtitle?: string;
  blocked?: string;
  expandLabel?: string;
  closeLabel?: string;
}) {
  return (
    <section
      aria-label="Now playing"
      className="coast-mini"
      data-playing={playing || undefined}
    >
      <button
        type="button"
        aria-label={blocked || (playing ? "Pause" : "Play")}
        disabled={!!blocked}
        onClick={toggle}
      >
        <Icon name={playing ? "pause" : "play"} />
      </button>
      <button type="button" aria-label={expandLabel} onClick={expand}>
        <strong>{title}</strong>
        <small>{error || subtitle || (playing ? "Playing" : "Paused")}</small>
      </button>
      <button type="button" aria-label={closeLabel} onClick={dismiss}>
        <Icon name="x" />
      </button>
    </section>
  );
}
