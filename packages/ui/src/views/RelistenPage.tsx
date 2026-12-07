import { useState } from "react";
import "./showShelf.css";
import { generatedTile, youtubeThumbnail } from "../lib/showTile";
import { usePoster } from "../lib/usePoster";
import {
  useShowLibrary,
  needsDesktopForRelisten,
  type ShowEntry,
} from "../lib/showLibrary";
import { useAudioSync } from "../lib/audioSyncSettings";
import PageHeader from "./PageHeader";

interface Props {
  onOpenShow(showKey: string): void;
}

/** Re-listen (SV-22): shows first, episodes one level in. The old list put
 *  every episode of every show in one flat column, which stopped being
 *  navigable at about two shows. */
export default function RelistenPage({ onOpenShow }: Props) {
  const { shows, loading, unwired, error } = useShowLibrary();
  const audioSync = useAudioSync();

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 p-4 md:p-6">
      <PageHeader
        title="Re-listen"
        subtitle={
          shows.length > 0
            ? `${shows.length} show${shows.length === 1 ? "" : "s"}`
            : undefined
        }
      />

      {/* `unwired` (no daemon — i.e. the web host) is NOT on its own a reason
          to send the user to the desktop. With Drive audio sync on, the synced
          half of the library plays here perfectly well: `useShowLibrary` merges
          it in regardless of the daemon, and `resolveAudioUrl` serves a
          drive-sourced episode without one. Short-circuiting on `unwired`
          hid a library the user could already play. EpisodeList has always
          drawn the line at `unwired && !audioSync.enabled`; this now
          matches. */}
      {error ? (
        <Empty>Couldn't reach the library — {error}</Empty>
      ) : loading ? (
        <Empty>Loading…</Empty>
      ) : shows.length === 0 ? (
        <Empty>
          {needsDesktopForRelisten(unwired, audioSync.enabled)
            ? "Re-listen episodes live on your computer. Open Savi on the " +
              "desktop to capture and play them — or turn on Google Drive " +
              "audio sync in settings to play your synced library here."
            : "Nothing captured yet. Watch something with the browser " +
              "extension and it will appear here."}
        </Empty>
      ) : (
        <ShowShelf shows={shows} onOpen={onOpenShow} />
      )}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={
        "rounded-card border border-dashed border-border bg-surface p-8 " +
        "text-center text-[15px] text-muted"
      }
    >
      {children}
    </div>
  );
}

export function ShowShelf({
  shows,
  onOpen,
}: {
  shows: ShowEntry[];
  onOpen(key: string): void;
}) {
  const [query, setQuery] = useState("");
  const normalize = (label: string) =>
    label
      .normalize("NFKC")
      .toLocaleLowerCase()
      .replace(/[\s._-]+/g, " ")
      .trim();
  const search = normalize(query);
  const visible = shows.filter((show) =>
    normalize(show.label).includes(search),
  );
  return (
    <div className="show-shelf">
      {(shows.length > 1 || query) && (
        <input
          type="search"
          aria-label="Find a show"
          placeholder="Find a show"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <ul>
        {visible.map((show) => (
          <li key={show.key}>
            <ShowTile show={show} onOpen={() => onOpen(show.key)} />
          </li>
        ))}
      </ul>
      {!!search && !visible.length && (
        <div role="status">
          No matching shows.{" "}
          <button onClick={() => setQuery("")}>Clear search</button>
        </div>
      )}
    </div>
  );
}

export function ShowTile({
  show,
  onOpen,
}: {
  show: ShowEntry;
  onOpen(): void;
}) {
  const tile = generatedTile(show.key, show.label);
  // YouTube thumbnails are free and keyless, unlike anything TMDB could
  // resolve for a video id. They're 16:9 in a 2:3 frame, so the artwork is
  // letterboxed over a blurred copy of itself rather than cropped — cropping a
  // thumbnail to portrait usually cuts the subject out of it.
  const thumb = youtubeThumbnail(show.cover.captureId);
  // Only ask the cloud when nothing cheaper already answered. A 501 (no TMDB
  // token on this deployment) resolves to null like any other failure, so the
  // generated tile below is always a complete fallback.
  const fetched = usePoster(show.key, show.label, thumb === null);
  // Tiles are 16:9, so the BACKDROP is the primary artwork and the portrait
  // poster is the fallback — a poster cropped to landscape usually loses the
  // title treatment, which is the part that makes a show recognisable.
  const art = fetched?.backdropUrl ?? fetched?.posterUrl ?? thumb;
  // A portrait poster in a landscape frame still needs letterboxing; a
  // backdrop and a YouTube thumbnail both fill it natively.
  const letterbox =
    art !== null && art === fetched?.posterUrl && !fetched?.backdropUrl;

  return (
    <button type="button" onClick={onOpen} className="show-tile">
      <span
        className="show-art"
        aria-hidden="true"
        style={{ background: tile.background }}
      >
        {art ? (
          <img
            src={art}
            alt=""
            loading="lazy"
            className={letterbox ? "show-poster" : undefined}
          />
        ) : (
          tile.initials
        )}
      </span>
      <span className="show-caption">
        <strong>{show.label}</strong>
        <small>
          {show.episodeCount} {show.episodeCount === 1 ? "episode" : "episodes"}
        </small>
      </span>
    </button>
  );
}
