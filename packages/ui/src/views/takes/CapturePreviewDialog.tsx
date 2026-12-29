import ReviewLineMeaning from "../ReviewLineMeaning";
import { formatDateTime } from "../../lib/format";
import { daemonApi as api } from "../../lib/instances";

import type { EpisodeSummary, TakeSummary } from "../../lib/types";

import Icon from "../Icon";
import ReadingDialog from "../ReadingDialog";
import { CoverageBar, clock } from "./captureCoverageView";

interface CapturePreviewDialogProps {
  episode: EpisodeSummary;
  current: TakeSummary;
  number: number | undefined;
  max: number;
  color: string;
  snippet: string;
  translated: boolean;
  toggleTranslation(): void;
  paused: boolean;
  previewFailed: boolean;
  closePreview(): void;
  toggle(): void;
  onAudio(audio: HTMLAudioElement | null): void;
  onPlay(audio: HTMLAudioElement): void;
  onPause(): void;
  onError(): void;
}

export function CapturePreviewDialog({
  episode,
  current,
  number,
  max,
  color,
  snippet,
  translated,
  toggleTranslation,
  paused,
  previewFailed,
  closePreview,
  toggle,
  onAudio,
  onPlay,
  onPause,
  onError,
}: CapturePreviewDialogProps) {
  return (
    <ReadingDialog
      sheet
      title={"Capture " + number}
      onClose={closePreview}
      footer={
        <button className="capture-primary" onClick={toggle}>
          <Icon name={paused ? "play" : "pause"} size={17} />
          {paused
            ? previewFailed
              ? "Retry audio"
              : "Play excerpt"
            : "Pause excerpt"}
        </button>
      }
    >
      <div className={"capture-detail " + color}>
        <div className="capture-art" aria-hidden="true" />
        <h3>{episode.title}</h3>
        <CoverageBar
          ranges={current.coveredRanges}
          max={max}
          on={current.enabled}
        />
        {current.coveredRanges.map(([a, b], i) => (
          <div key={i}>
            <p>
              Starts <strong>{clock(a)}</strong>
            </p>
            <p>
              Ends <strong>{clock(b)}</strong>
            </p>
          </div>
        ))}
        <p>
          Enabled <strong>{current.enabled ? "Yes" : "No"}</strong>
        </p>

        {snippet && (
          <blockquote>
            <span lang={episode.lang ?? undefined}>{snippet}</span>
            {episode.lang && episode.lang !== "en" && (
              <>
                <button
                  className="translation-toggle"
                  onClick={() => toggleTranslation()}
                >
                  {translated ? "Hide translation" : "Show translation"}
                </button>
                {translated && (
                  <ReviewLineMeaning line={snippet} lang={episode.lang} />
                )}
              </>
            )}
          </blockquote>
        )}
        <details>
          <summary>Recorded {formatDateTime(current.createdAtMs)}</summary>
          <audio
            className="take-audio"
            controls
            preload="none"
            aria-label="Capture audio"
            ref={onAudio}
            src={api.takeAudioUrl(episode.id, current.takeId)}
            onPlay={(e) => onPlay(e.currentTarget)}
            onPause={onPause}
            onError={onError}
          />
        </details>
        {previewFailed && <p role="alert">Preview unavailable.</p>}
      </div>
    </ReadingDialog>
  );
}
