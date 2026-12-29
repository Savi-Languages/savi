import { TitleAndDescription } from "../TitleAndDescription";
import ReadingDialog from "../ReadingDialog";
import FaultNotice from "../FaultNotice";
import Icon from "../Icon";
import { type ImmersionMode } from "../../lib/immersion";

import type { LibraryEpisode } from "../../lib/driveLibrary";
import { type SaviError } from "../../lib/saviError";
import type { ReactNode } from "react";
import { btn, panel } from "./PracticeGuidance";

export function PracticeEpisodeRow({
  episode,
  onChoose,
}: {
  episode: { id: string; title: string; show?: string | null };
  onChoose: (id: string) => void;
}) {
  return (
    <button className="practice-selection" onClick={() => onChoose(episode.id)}>
      <i className="practice-art" />
      <span>
        {episode.title}
        <small>{episode.show}</small>
      </span>
      <Icon name="forward" size={16} />
    </button>
  );
}

export function RetryNotice({
  fault,
  label,
  retry,
}: {
  fault: SaviError;
  label: string;
  retry: () => void;
}) {
  return (
    <div className={panel}>
      <FaultNotice fault={fault} />
      <button className={btn} onClick={retry}>
        {label}
      </button>
    </div>
  );
}

export function ImmersionPreferences({
  close,
  mode,
  busy,
  changeMode,
  autoplay,
  error,
}: {
  close(): void;
  mode: ImmersionMode;
  busy: boolean;
  changeMode(mode: ImmersionMode): Promise<void>;
  autoplay: ReactNode;
  error: string;
}) {
  return (
    <ReadingDialog title="Immersion preferences" onClose={close}>
      <div className="subtitle-prefs">
        {(["watch", "explore", "listen"] as const).map((m, i) => (
          <label key={m} className="subtitle-pref">
            <TitleAndDescription
              title={["Watch", "Explore", "Listen"][i]}
              description={
                [
                  "Keep subtitles out of the way until you ask for help.",
                  "Show dialogue and make expressions easy to inspect.",
                  "Hear the moment first, then reveal the words.",
                ][i]
              }
            />
            <input
              type="radio"
              name="immersion-mode"
              aria-label={["Watch", "Explore", "Listen"][i]}
              checked={mode === m}
              disabled={busy}
              onChange={() => void changeMode(m)}
            />
          </label>
        ))}
        {autoplay}
        <p>
          This choice also applies to the extension. Paused hover suggestions
          require separate consent.
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
    </ReadingDialog>
  );
}

export function PracticeRecording({
  episodeId,
  busy,
  choose,
  episodes,
}: {
  episodeId: string;
  busy: boolean;
  choose(id: string): void;
  episodes: LibraryEpisode[];
}) {
  return (
    <label className="practice-recording">
      Recording
      <select
        aria-label="Recording"
        value={episodeId}
        disabled={busy}
        onChange={(e) => choose(e.target.value)}
      >
        {episodes.map((e) => (
          <option key={e.id} value={e.id}>
            {e.title}
          </option>
        ))}
      </select>
    </label>
  );
}
