import { languageLabel } from "../coast/languageLabel";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import { latestEpisodeReadings } from "../lib/episodeReading";
import { readingProgress } from "./useEpisodeReading";
import { matchesLanguage } from "../lib/languageTag";
import type { ReadingSummary } from "../lib/reading";
import CoastPage from "./CoastPage";
import { Shows } from "../coast/studio/Shows";
import { useAppLang } from "../lib/appLang";
import { navigate } from "../lib/navigation";
import LoadingLabel from "./LoadingLabel";
import "./showShelf.css";
import { useEffect, useRef } from "react";
import { useRelistenCatalog } from "../lib/relistenCatalog";
import ShowArtwork from "./ShowArtwork";
import Icon from "./Icon";
import { needsDesktopForRelisten, type ShowEntry } from "../lib/showLibrary";
import { useAudioSync } from "../lib/audioSyncSettings";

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

  const lang = useAppLang();
  const { books } = useReadingSummaries();
  const places = new Map<string, ReadingSummary>();
  for (const b of latestEpisodeReadings(books ?? [])) {
    if (
      !b.source ||
      b.progress.archived ||
      b.progress.finished ||
      !matchesLanguage(b.lang, lang) ||
      !b.progress.lastReadAtMs
    )
      continue;
    const previous = places.get(b.source.showKey);
    if ((previous?.progress.lastReadAtMs ?? 0) < b.progress.lastReadAtMs)
      places.set(b.source.showKey, b);
  }
  const needle = librarySearchKey(search[0]);
  const visible = shows.filter((show) =>
    librarySearchKey(show.label + " " + (show.cover.title ?? "")).includes(
      needle,
    ),
  );
  const tail = (
    <>
      {error && !shows.length ? (
        <Empty>{error}</Empty>
      ) : loading ? (
        <Empty>
          <LoadingLabel>Loading…</LoadingLabel>
        </Empty>
      ) : shows.length === 0 && !more ? (
        <Empty>
          {needsDesktopForRelisten(unwired, audioSync.enabled)
            ? "Recordings live on your computer. Open Soak on the " +
              "desktop to capture them or turn on Google Drive " +
              "audio sync in Settings to read or listen here."
            : "No shows in this language yet. Try All languages or capture " +
              "a show with the browser extension."}
        </Empty>
      ) : needle && !visible.length ? (
        <p role="status">
          {more ? "No matches in loaded shows." : "No matching shows."}
        </p>
      ) : null}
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
    </>
  );
  return (
    <CoastPage
      page="shows"
      onCommand={(cmd) => {
        if (cmd.startsWith("selectSeries:"))
          onOpenShow(cmd.slice("selectSeries:".length));
        if (cmd === "clear:$showSearch") search[1]("");
        if (cmd === "go:offline")
          navigate({ page: "reading", downloads: true });
      }}
    >
      <Shows
        query={search[0]}
        onQuery={search[1]}
        tail={tail}
        data={{
          shows: visible.map((show, i) => ({
            id: show.key,
            name: show.label,
            lang,
            description:
              (more || error
                ? ""
                : show.episodeCount +
                  (show.episodeCount === 1 ? " episode" : " episodes") +
                  " · ") + languageLabel(lang),
            progress: readingProgress(places.get(show.key)),
            image: i % 2 ? "Market" : "Harbor",
            cover: (
              <ShowArtwork
                coast
                fallback={
                  i % 3 === 0 ? "Harbor" : i % 3 === 1 ? "Market" : "Fruit"
                }
                showKey={show.key}
                title={show.label}
                captureId={show.cover.captureId}
              />
            ),
          })),
        }}
      />
    </CoastPage>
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
    const root = marker.closest(".scroll, main");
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
