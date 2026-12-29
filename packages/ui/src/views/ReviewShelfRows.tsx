import { TitleAndDescription } from "./TitleAndDescription";

import { episodeCountLabel } from "../lib/format";
import type { LibraryEpisode } from "../lib/driveLibrary";
import ShowArtwork from "./ShowArtwork";
import type { ShelfEpisode } from "../lib/reviewEpisodeShelf";
import LoadingLabel from "./LoadingLabel";

export function rowTitle(episode: ShelfEpisode) {
  const prefix = episode.show + " ";
  const marker = episode.title.slice(prefix.length);
  return episode.title.startsWith(prefix) && /^S[0-9]+E[0-9]+$/.test(marker)
    ? marker
    : episode.title;
}
function episodeStatus(episode: ShelfEpisode) {
  if (episode.ready) return readyCount(episode);
  if (episode.nextDue) {
    const due = new Date(episode.nextDue).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    return "Next review " + due;
  }
  return episode.saved + " saved";
}
function readyCount(episode: ShelfEpisode) {
  const unit = episode.ready === 1 ? "item" : "items";
  return `${episode.ready} ${unit} ready`;
}

export function ShelfShowRows({
  shows,
  counts,
  countsByShow,
  covers,
  onShow,
}: {
  shows: readonly string[];
  counts(name: string): { episodes: number; due: number } | undefined;
  countsByShow: ReadonlyMap<string, number>;
  covers: ReadonlyMap<string, LibraryEpisode>;
  onShow(name: string): void;
}) {
  return (
    <ul aria-label="Shows">
      {shows.map((name) => {
        const total = counts(name);
        const count = Math.max(
          total?.episodes ?? 0,
          countsByShow.get(name) ?? 0,
        );
        return (
          <li key={name}>
            <button
              type="button"
              aria-label={name}
              data-show={name}
              onClick={() => onShow(name)}
            >
              <span data-coast-art="" aria-hidden="true" className="due-art">
                <ShowArtwork
                  coast
                  showKey={covers.get(name)?.showId || name}
                  title={name}
                  captureId={covers.get(name)?.captureId}
                />
              </span>
              <TitleAndDescription
                title={name}
                description={count > 0 ? episodeCountLabel(count) : undefined}
              />
              {total && (
                <span className="due-count" aria-hidden="true">
                  {total.due} due
                </span>
              )}
              <span aria-hidden="true">›</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function ShelfEpisodeRows({
  show,
  rows,
  opening,
  sources,
  onEpisode,
}: {
  show: string;
  rows: readonly ShelfEpisode[];
  opening: string;
  sources: ReadonlyMap<string, LibraryEpisode>;
  onEpisode(episode: ShelfEpisode, button: HTMLButtonElement): void;
}) {
  return (
    <ul aria-label={show}>
      {rows.map((e, i) => (
        <li key={e.key}>
          <button
            type="button"
            aria-label={
              `Review ${show}, ${rowTitle(e)}, ${readyCount(e)}` +
              (e.ready ? "" : ", " + episodeStatus(e))
            }
            disabled={(!e.ready && !sources.has(e.key)) || !!opening}
            onClick={(ev) => onEpisode(e, ev.currentTarget)}
          >
            <small aria-hidden="true" className="due-number">
              {i + 1}
            </small>
            <TitleAndDescription
              title={rowTitle(e)}
              description={
                !e.saved && !e.ready ? "Generate cards" : episodeStatus(e)
              }
            />
            {opening === e.show + "|" + e.key ? (
              <LoadingLabel>Opening…</LoadingLabel>
            ) : (
              e.ready > 0 && (
                <span className="due-action" aria-hidden="true">
                  Review
                </span>
              )
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}
