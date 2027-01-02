import type { LibraryEpisode } from "../../lib/driveLibrary";
import { episodeNumbers } from "../../lib/episodeDisplay";
import { formatDuration } from "../../lib/format";
import { youtubeThumbnail } from "../../lib/showTile";
import Icon from "../Icon";
import LoadingLabel from "../LoadingLabel";
import { EpisodeCover } from "../ShowArtwork";

export function EpisodeSummary({
  episode,
  title,
  subtitle,
  language,
  opening,
  remaining,
  elapsed,
  progress,
  finished,
}: {
  episode: LibraryEpisode;
  title: string;
  subtitle?: string;
  language?: string | null;
  opening: boolean;
  remaining: number;
  elapsed: number;
  progress: string;
  finished: boolean;
}) {
  const { number, season, firstSeason } = episodeNumbers(title);
  const meta = [
    !firstSeason && season,
    subtitle && number,
    remaining
      ? formatDuration(remaining) + " left"
      : formatDuration(episode.durationMs),
  ].filter(Boolean);
  return (
    <>
      {youtubeThumbnail(episode.captureId) ? (
        <span className="episode-thumb">
          <EpisodeCover episode={episode} />
        </span>
      ) : (
        <span
          className="episode-symbol"
          data-state={finished ? "done" : progress ? "started" : "new"}
          aria-hidden="true"
        >
          <Icon
            name={finished ? "check" : progress ? "waveform" : "book"}
            size={21}
          />
        </span>
      )}
      <span className="episode-copy">
        <span className="episode-title">
          {subtitle || number || title}
          {number && <span className="sr-only"> {title}</span>}
        </span>
        <span className="episode-meta">
          {meta.join(" · ")}
          {language && (
            <>
              {" · "}
              <span lang={episode.lang ?? undefined}>{language}</span>
            </>
          )}
          {episode.source === "drive" && " · Drive"}
        </span>
        {opening ? (
          <LoadingLabel>Opening…</LoadingLabel>
        ) : remaining ? (
          <progress
            className="coast-episode-progress"
            aria-label="Listening progress"
            value={elapsed}
            max={episode.durationMs}
          />
        ) : (
          progress && <small>{progress}</small>
        )}
      </span>
    </>
  );
}
