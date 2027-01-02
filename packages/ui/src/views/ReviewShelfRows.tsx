import Icon from "./Icon";
import { episodeNumbers, episodeSubtitle } from "../lib/episodeDisplay";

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

export function ReviewShow({
  name,
  episode,
  count,
  due,
  onShow,
  grid,
}: {
  name: string;
  episode?: LibraryEpisode;
  count?: number;
  due?: number;
  onShow?: (name: string) => void;
  grid?: boolean;
}) {
  return (
    <button
      type="button"
      className="review-series"
      aria-label={name}
      data-show={grid ? name : undefined}
      onClick={() => onShow?.(name)}
    >
      <ShowArtwork
        coast
        jacket
        showKey={episode?.showId?.trim() || name}
        title={name}
        captureId={episode?.captureId}
      />
      <span className="review-series-title">
        <strong>{name}</strong>
        <small>
          {count ? episodeCountLabel(count) : null}
          {grid && due !== undefined && (
            <span>
              {count ? " · " : ""}
              {due.toLocaleString()} due
            </span>
          )}
        </small>
      </span>
      {!grid && due !== undefined && (
        <span className="series-total">{due.toLocaleString()} due</span>
      )}
      {!grid && <Icon name="forward" size={16} />}
    </button>
  );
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
    <ul className="review-shows-grid" aria-label="Shows">
      {shows.map((name) => {
        const total = counts(name);
        const count = Math.max(
          total?.episodes ?? 0,
          countsByShow.get(name) ?? 0,
        );
        return (
          <li key={name}>
            <ReviewShow
              grid
              name={name}
              episode={covers.get(name)}
              count={count}
              due={total?.due}
              onShow={onShow}
            />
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
    <ul aria-label={show} className="review-episode-list">
      {rows.map((e) => {
        const title = rowTitle(e);
        const { number, season, firstSeason } = episodeNumbers(title);
        const named =
          number && episodeSubtitle(title, sources.get(e.key)?.title ?? "");
        const status =
          !e.saved && !e.ready && sources.has(e.key)
            ? "Generate cards"
            : episodeStatus(e);
        return (
          <li key={e.key}>
            <button
              type="button"
              aria-label={
                `Review ${show}, ${title}, ${readyCount(e)}` +
                (e.ready ? "" : ", " + status)
              }
              disabled={(!e.ready && !sources.has(e.key)) || !!opening}
              onClick={(ev) => onEpisode(e, ev.currentTarget)}
            >
              <span className="review-row-icon" data-ready={!!e.ready}>
                <Icon
                  name={
                    e.ready ? "cards" : sources.has(e.key) ? "plus" : "clock"
                  }
                  size={20}
                />
              </span>
              <span className="review-series-title">
                <strong>
                  {named || number || title}
                  {number && <span className="sr-only"> {title}</span>}
                </strong>
                <small>
                  {[!firstSeason && season, named && number, status]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              {opening === e.show + "|" + e.key ? (
                <LoadingLabel>Opening…</LoadingLabel>
              ) : e.ready || sources.has(e.key) ? (
                <Icon name="forward" size={18} />
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
