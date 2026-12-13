import LoadingLabel from "./LoadingLabel";
import "./showShelf.css";
import { useEffect, useRef } from "react";
import { useRelistenCatalog } from "../lib/relistenCatalog";
import ShowArtwork from "./ShowArtwork";
import Icon from "./Icon";
import { needsDesktopForRelisten, type ShowEntry } from "../lib/showLibrary";
import { useAudioSync } from "../lib/audioSyncSettings";
import LibraryHeader from "./LibraryHeader";
import { librarySearchKey } from "../lib/librarySearch";

export type ShowSearch = [query: string, setQuery: (value: string) => void];
interface Props {
  onOpenShow(showKey: string): void;
  search: ShowSearch;
}

/** Paged shows in the current study language. */
export default function RelistenPage({ onOpenShow, search }: Props) {
  const { key, shows, loading, unwired, error, load, busy, more } =
    useRelistenCatalog();
  const audioSync = useAudioSync();

  return (
    <div className="library-shows">
      <LibraryHeader shelf="shows" />
      {error && !shows.length ? (
        <Empty>{error}</Empty>
      ) : loading ? (
        <Empty>
          <LoadingLabel>Loading…</LoadingLabel>
        </Empty>
      ) : shows.length === 0 && !more ? (
        <Empty>
          {needsDesktopForRelisten(unwired, audioSync.enabled)
            ? "Recordings live on your computer. Open Savi on the " +
              "desktop to capture them or turn on Google Drive " +
              "audio sync in Settings to read or listen here."
            : "No shows in this language yet. Try All languages or capture " +
              "a show with the browser extension."}
        </Empty>
      ) : (
        <ShowShelf
          shows={shows}
          search={search}
          onOpen={onOpenShow}
          partial={more || !!error}
        />
      )}
      {error && (
        <button
          className="secondary-btn"
          disabled={busy}
          onClick={() => load("retry")}
        >
          Retry recordings
        </button>
      )}
      {more && (
        <ShowShelfTail
          key={key}
          shows={shows}
          filtering={!!librarySearchKey(search[0])}
          busy={busy}
          load={load}
        />
      )}
    </div>
  );
}

// Each source pages recordings, so a whole page may add just one title.
// Show each result immediately, then fill a batch of distinct shows. Stop
// speculating after four pages unless the user still cannot scroll.
function ShowShelfTail({
  shows,
  filtering,
  busy,
  load,
}: Pick<ReturnType<typeof useRelistenCatalog>, "shows" | "busy" | "load"> & {
  filtering: boolean;
}) {
  const tail = useRef<HTMLDivElement>(null);
  const batch = useRef({ goal: 12, remaining: 3 });
  useEffect(() => {
    const marker = tail.current;
    if (!marker || busy) return;
    const root = marker.closest("main");
    if (!root) return;
    let requested = false;
    function request() {
      if (requested) return;
      requested = true;
      const demand = batch.current;
      if (shows.length >= demand.goal || !demand.remaining) {
        demand.goal = shows.length + 8;
        demand.remaining = 4;
      }
      demand.remaining--;
      load("more");
    }
    const nearEnd = () => {
      const space = root.scrollHeight - root.clientHeight;
      if (
        (!filtering && space <= 0) ||
        (root.scrollTop > 0 && space - root.scrollTop < 340)
      )
        request();
    };
    // A local search with no matches must not drain the entire catalog.
    // A scroll through filtered results still requests the next batch.
    const frame = requestAnimationFrame(() => {
      if (filtering) return;
      const { goal, remaining } = batch.current;
      if (shows.length < goal && remaining) request();
      else nearEnd();
    });
    root.addEventListener("scroll", nearEnd, { passive: true });
    window.addEventListener("resize", nearEnd);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll", nearEnd);
      window.removeEventListener("resize", nearEnd);
    };
  }, [busy, shows, load, filtering]);
  return (
    <div ref={tail} className="show-shelf-tail" role="status">
      {busy && <LoadingLabel>Loading shows…</LoadingLabel>}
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
  search: [query, setQuery],
  onOpen,
  partial = false,
}: {
  shows: ShowEntry[];
  search: ShowSearch;
  onOpen(key: string): void;
  partial?: boolean;
}) {
  const needle = librarySearchKey(query);
  const visible = shows.filter((show) =>
    librarySearchKey(show.label).includes(needle),
  );
  return (
    <div className="show-shelf">
      {(partial || shows.length > 1 || query) && (
        <div className="library-search">
          <Icon name="search" size={19} />
          <input
            type="search"
            aria-label="Find a show"
            placeholder="Find a show"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      <ul>
        {visible.map((show) => (
          <li key={show.key}>
            <ShowTile
              show={show}
              partial={partial}
              onOpen={() => onOpen(show.key)}
            />
          </li>
        ))}
      </ul>
      {!!needle && !visible.length && (
        <div role="status">
          {partial ? "No matches in loaded shows." : "No matching shows."}{" "}
          <button onClick={() => setQuery("")}>Clear search</button>
        </div>
      )}
    </div>
  );
}

export function ShowTile({
  show,
  onOpen,
  partial = false,
}: {
  show: ShowEntry;
  onOpen(): void;
  partial?: boolean;
}) {
  return (
    <button type="button" onClick={onOpen} className="show-tile">
      <ShowArtwork
        showKey={show.key}
        title={show.label}
        captureId={show.cover.captureId}
      />
      <span className="show-caption">
        <strong>{show.label}</strong>{" "}
        {!partial && (
          <small>
            {show.episodeCount}{" "}
            {show.episodeCount === 1 ? "episode" : "episodes"}
          </small>
        )}
      </span>
      <Icon className="show-disclosure" name="forward" size={17} />
    </button>
  );
}
