import { useShowLibrary } from "../lib/showLibrary";
import { displayTitle, showOf } from "../lib/episodeDisplay";
import { reviewEpisodeIdentity } from "../lib/reviewEpisodeShelf";
import type { LibraryEpisode } from "../lib/driveLibrary";
import ReadingDialog from "./ReadingDialog";
import EpisodeSuggestions from "./EpisodeSuggestions";
import ShowArtwork from "./ShowArtwork";
import LoadMore from "../coast/LoadMore";
import { usePageSnapshot } from "../lib/usePageSnapshot";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../lib/api";
import type {
  ShelfEpisode,
  ShelfPage,
  ShelfQuery,
} from "../lib/reviewEpisodeShelf";
import LoadingLabel from "./LoadingLabel";
import Icon from "./Icon";

const refreshIntervalMs = 60_000;

interface Props {
  size?: number;
  onAdded?(): void;
  lang: string;
  active: boolean;
  show?: string;
  selectShow(name: string): void;
  revision: number;
  fetchPage(
    query: ShelfQuery,
    signal?: AbortSignal,
    onPreparing?: () => void,
  ): Promise<ShelfPage>;
  openLegacy(): Promise<void>;
  sync(): Promise<void>;
  start(episode: ShelfEpisode, page: ShelfPage): void;
}
function rowTitle(episode: ShelfEpisode) {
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
export default function ReviewEpisodeShelf({
  size = 10,
  onAdded,
  lang,
  active,
  show,
  selectShow,
  revision,
  fetchPage,
  openLegacy,
  sync,
  start,
}: Props) {
  const all = true;
  const library = useShowLibrary();
  const [selected, select] = useState<{
    row: ShelfEpisode;
    episode: LibraryEpisode;
    button: HTMLButtonElement;
  }>();
  const [visible, showMore] = useState(20);
  const [pastShows, saveShows] = useState<ShelfPage[]>([]);
  const [pastEpisodes, saveEpisodes] = useState<ShelfPage[]>([]);
  const prior = show ? pastEpisodes : pastShows;
  const accumulate = show ? saveEpisodes : saveShows;
  useEffect(() => {
    showMore(20);
    saveEpisodes([]);
    select(undefined);
  }, [show, lang]);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [showsCursors, setShowsCursors] = useState<string[]>([]);
  const [episodeCursors, setEpisodeCursors] = useState<string[]>([]);
  const cursors = show ? episodeCursors : showsCursors;
  const setCursors = show ? setEpisodeCursors : setShowsCursors;
  const showReturn = useRef<{ name: string; top: number } | undefined>(
    undefined,
  );
  const after = cursors[cursors.length - 1];
  const [reload, setReload] = useState(0);
  const [status, setStatus] = useState<
    "loading" | "ready" | "legacy" | "error"
  >("loading");
  const [preparing, setPreparing] = useState(false);
  const [message, setMessage] = useState("");
  const [opening, setOpening] = useState("");
  const version = useRef(0);
  const requestedAt = useRef(0);
  const lifetime = useRef<AbortController | null>(null);
  const shelf = useRef<HTMLElement>(null);
  const savedScroll = useRef(0);
  const lastRow = useRef<HTMLButtonElement | null>(null);
  const wasActive = useRef(active);
  const focusAfterLoad = useRef<"return" | "page" | "legacy" | null>(null);
  const pageQuery = useMemo<ShelfQuery>(
    () => ({
      lang,
      all,
      q: query,
      show,
      shows: show ? undefined : true,
      after,
      limit: 12,
    }),
    [lang, all, query, show, after],
  );
  const [page, setPage] = usePageSnapshot<ShelfPage | undefined>(
    "review:" + JSON.stringify(pageQuery),
    undefined,
  );
  const hasRows = (result: ShelfPage) =>
    (result.shows ?? result.episodes).length > 0;
  function firstPages() {
    saveEpisodes([]);
    saveShows([]);
    showMore(20);
    setShowsCursors([]);
    setEpisodeCursors([]);
  }
  useEffect(() => {
    const term = search.trim();
    if (term === query) return;
    const timeout = window.setTimeout(() => {
      setQuery(term);
      firstPages();
    }, 200);
    return () => window.clearTimeout(timeout);
  }, [search, query]);
  useEffect(() => {
    const current = ++version.current;
    if (!active) {
      wasActive.current = false;
      return;
    }
    const controller = new AbortController();
    lifetime.current = controller;
    if (!wasActive.current) focusAfterLoad.current = "return";
    wasActive.current = true;
    setStatus(page ? "ready" : "loading");
    setPreparing(false);
    setMessage("");
    setOpening("");
    requestedAt.current = Date.now();
    fetchPage(pageQuery, controller.signal, () => {
      if (current === version.current) setPreparing(true);
    })
      .then((result) => {
        if (current !== version.current) return;
        if (pageQuery.after && !hasRows(result)) {
          {
            setCursors((old) => old.slice(0, -1));
            accumulate((old) => old.slice(0, -1));
          }
          return;
        }

        setPage(result);
        setStatus("ready");
      })
      .catch((cause: unknown) => {
        if (current !== version.current) return;
        if (
          page &&
          !(
            cause instanceof ApiError &&
            [401, 403, 404, 405].includes(cause.status)
          )
        ) {
          setStatus("ready");
          setMessage("Couldn’t update this list. Tap Sync now to retry.");
          return;
        }
        setPage(undefined);
        // The old server has one unpaged route. Do not download that collection
        // as a side effect of visiting the shelf.
        if (cause instanceof ApiError && [404, 405].includes(cause.status))
          setStatus("legacy");
        else {
          setStatus("error");
          setMessage("Couldn’t load your saved episodes.");
        }
      });
    return () => {
      controller.abort();
      version.current++;
    };
  }, [active, pageQuery, fetchPage, reload, revision]);
  useLayoutEffect(() => {
    const focus = focusAfterLoad.current;
    if (!active || !page || status !== "ready" || !focus || !shelf.current)
      return;
    focusAfterLoad.current = null;
    const root = shelf.current;
    // The download button disappears when the shelf opens. Move keyboard
    // focus to its first heading unless the learner moved on while waiting.
    if (focus === "legacy" && document.activeElement !== document.body) return;
    if (focus === "return") {
      const scroller = root.closest("main");
      if (scroller) scroller.scrollTop = savedScroll.current;
      if (lastRow.current?.isConnected && !lastRow.current.disabled) {
        lastRow.current.focus({ preventScroll: true });
        return;
      }
    }
    const target =
      root.querySelector<HTMLElement>("h2") ??
      root.querySelector<HTMLInputElement>("input[type=search]");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }, [active, page, status]);
  // A phone can resume as soon as the new page is visible. Register the
  // refresh listener in the same commit that makes its rows available.
  useLayoutEffect(() => {
    if (!active || status !== "ready" || opening) return;
    const controller = new AbortController();
    let checking = false;
    const refresh = async () => {
      if (document.visibilityState !== "visible" || checking) return;
      checking = true;
      requestedAt.current = Date.now();
      const current = version.current;
      try {
        const result = await fetchPage(pageQuery, controller.signal);
        if (controller.signal.aborted || current !== version.current) return;
        if (pageQuery.after && !hasRows(result)) {
          setCursors((old) => old.slice(0, -1));
          accumulate((old) => old.slice(0, -1));
        } else setPage(result);
      } catch {
        // Keep usable rows while a background refresh is offline.
      } finally {
        checking = false;
      }
    };
    // The app can sleep between a request and its render. Its old response
    // may omit words that became due while the screen was off.
    if (Date.now() - requestedAt.current >= refreshIntervalMs) void refresh();
    const timer = window.setInterval(refresh, refreshIntervalMs);
    document.addEventListener("visibilitychange", refresh);
    // MobileApp also signals a native resume through the online event.
    window.addEventListener("online", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [active, status, opening, fetchPage, pageQuery]);
  async function open(episode: ShelfEpisode, button: HTMLButtonElement) {
    if (opening) return;
    const current = ++version.current;
    lastRow.current = button;
    savedScroll.current = shelf.current?.closest("main")?.scrollTop ?? 0;
    setMessage("");
    setOpening(episode.show + "|" + episode.key);
    try {
      const batch = await fetchPage(
        {
          lang,
          all: false,
          show: episode.show,
          episode: episode.key,
          limit: size,
        },
        lifetime.current?.signal,
      );
      if (current !== version.current) return;
      if (batch.items.length) start(episode, batch);
      else setReload((n) => n + 1);
    } catch {
      if (current === version.current)
        setMessage("Couldn’t open this episode. Try again.");
    } finally {
      if (current === version.current) setOpening("");
    }
  }
  // Earlier paginated servers return
  // bounded episode summaries for this request.
  const visiblePrior = after ? prior : [];
  const responses = page ? [...visiblePrior, page] : visiblePrior;
  const shows = [
    ...new Set(
      responses.flatMap((p) => p.shows ?? p.episodes.map((e) => e.show)),
    ),
  ];
  const merged = new Map<string, ShelfEpisode>();
  for (const p of responses)
    for (const row of p.episodes)
      if (row.show === show) merged.set(row.key, row);
  const sources = new Map<string, LibraryEpisode>();
  const covers = new Map<string, LibraryEpisode>();
  const countsByShow = new Map<string, number>();
  if (lang === "ja")
    for (const ep of library.episodes) {
      const name = showOf(ep) ?? "Other watching";
      covers.set(name, ep);
      countsByShow.set(name, (countsByShow.get(name) ?? 0) + 1);
      if (!show) {
        if (
          !shows.includes(name) &&
          name.toLocaleLowerCase().includes(query.toLocaleLowerCase())
        )
          shows.push(name);
        continue;
      }
      if (name !== show) continue;
      const { key, title } = reviewEpisodeIdentity({
        show: name,
        episodeId: ep.id,
        episodeTitle: displayTitle(ep),
      });
      if (!title.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
        continue;
      sources.set(key, ep);
      if (!merged.has(key))
        merged.set(key, {
          show: name,
          title,
          key,
          ready: 0,
          saved: 0,
          nextDue: null,
        });
    }
  const rows = Array.from(merged.values()).sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { numeric: true }),
  );
  const totalRows = show ? rows.length : shows.length;
  useLayoutEffect(() => {
    if (show || !active || !page || !showReturn.current) return;
    const saved = showReturn.current;
    showReturn.current = undefined;
    const scroller = shelf.current?.closest("main");
    if (scroller) scroller.scrollTop = saved.top;
    Array.from(
      shelf.current?.querySelectorAll<HTMLButtonElement>("[data-show]") ?? [],
    )
      .find((button) => button.dataset.show === saved.name)
      ?.focus({ preventScroll: true });
  }, [show, active, page]);
  function counts(name: string) {
    const found = page?.showCounts?.find((c) => c.name === name);
    if (found) return found;
    // A paginated episode response can omit part of the show.
    if (!page || page.next || after || query || !page.episodes.length) return;
    const rows = page.episodes.filter((e) => e.show === name);
    if (rows.length)
      return {
        episodes: rows.length,
        due: rows.reduce((n, e) => n + e.ready, 0),
      };
  }
  const updating = opening === "sync" || (status === "loading" && !!page);
  return (
    <section
      ref={shelf}
      hidden={!active}
      aria-label="Episodes"
      aria-busy={status === "loading"}
      className="review-episode-shelf"
    >
      <>
        <div className="review-shelf-tools">
          <button
            aria-label={updating ? "Syncing episodes" : "Sync now"}
            aria-busy={updating}
            title="Sync now"
            className="icon-btn"
            disabled={status === "legacy" || status === "loading" || !!opening}
            onClick={async () => {
              const current = ++version.current;
              setOpening("sync");
              try {
                await sync();
                if (current === version.current) setReload((n) => n + 1);
              } catch {
                if (current === version.current)
                  setMessage("Couldn’t sync your episodes. Try again.");
              } finally {
                if (current === version.current) setOpening("");
              }
            }}
          >
            {updating ? (
              <LoadingLabel>
                <span className="sr-only">Syncing…</span>
              </LoadingLabel>
            ) : (
              <Icon name="refresh" size={20} />
            )}
          </button>
        </div>
        <div className="pref-find">
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label={show ? "Find an episode" : "Find a show or episode"}
            placeholder={show ? "Find an episode" : "Find a show"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </>
      <h2 className="sr-only" tabIndex={-1}>
        {show ? "Episodes" : "Shows"}
      </h2>
      {status === "legacy" ? (
        <div className="review-legacy-download">
          <p>This server downloads your saved reviews together.</p>
          <button
            className="reading-primary"
            disabled={!!opening}
            onClick={async () => {
              const current = ++version.current;
              focusAfterLoad.current = "legacy";
              setOpening("legacy");
              setMessage("");
              try {
                await openLegacy();
                if (current === version.current) setReload((n) => n + 1);
              } catch {
                if (current === version.current)
                  setMessage("Couldn’t download saved reviews. Try again.");
              } finally {
                if (current === version.current) setOpening("");
              }
            }}
          >
            {opening === "legacy" ? (
              <LoadingLabel>Opening saved episodes…</LoadingLabel>
            ) : (
              "Download saved reviews"
            )}
          </button>
        </div>
      ) : status === "error" ? (
        <button className="linklike" onClick={() => setReload((n) => n + 1)}>
          Retry episodes
        </button>
      ) : !page && !totalRows ? (
        <p role="status" className="review-shelf-pending">
          <LoadingLabel>
            {preparing
              ? "Preparing your saved episodes…"
              : show
                ? "Loading episodes…"
                : "Loading shows…"}
          </LoadingLabel>
        </p>
      ) : !totalRows ? (
        <p className="text-muted">
          {query
            ? "No matching episodes."
            : all
              ? "No saved episodes yet."
              : "No episodes ready to review."}
        </p>
      ) : !show ? (
        <ul aria-label="Shows">
          {shows.slice(0, visible).map((name) => {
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
                  onClick={() => {
                    showReturn.current = {
                      name,
                      top: shelf.current?.closest("main")?.scrollTop ?? 0,
                    };
                    setEpisodeCursors([]);
                    focusAfterLoad.current = "page";
                    selectShow(name);
                  }}
                >
                  <span
                    data-coast-art=""
                    aria-hidden="true"
                    className="due-art"
                  >
                    <ShowArtwork
                      coast
                      showKey={covers.get(name)?.showId || name}
                      title={name}
                      captureId={covers.get(name)?.captureId}
                    />
                  </span>
                  <span>
                    <strong>{name}</strong>
                    {count > 0 && (
                      <small>
                        {count} {count === 1 ? "episode" : "episodes"}
                      </small>
                    )}
                  </span>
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
      ) : (
        <ul aria-label={show}>
          {rows.slice(0, visible).map((e, i) => (
            <li key={e.key}>
              <button
                type="button"
                aria-label={
                  `Review ${show}, ${rowTitle(e)}, ${readyCount(e)}` +
                  (e.ready ? "" : ", " + episodeStatus(e))
                }
                disabled={(!e.ready && !sources.has(e.key)) || !!opening}
                onClick={(ev) => {
                  const episode = sources.get(e.key);
                  if (episode)
                    select({ row: e, button: ev.currentTarget, episode });
                  else void open(e, ev.currentTarget);
                }}
              >
                <small aria-hidden="true" className="due-number">
                  {i + 1}
                </small>
                <span>
                  <strong>{rowTitle(e)}</strong>
                  <small>
                    {!e.saved && !e.ready ? "Generate cards" : episodeStatus(e)}
                  </small>
                </span>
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
      )}
      {!!message && <p role="alert">{message}</p>}
      {visible < totalRows ? (
        <LoadMore count={visible} load={() => showMore((n) => n + 20)} />
      ) : page?.next ? (
        <LoadMore
          count={prior.length}
          busy={status !== "ready"}
          failed={!!message}
          load={() => {
            if (!page.next) return;
            accumulate([...prior, page]);
            setCursors((old) => [...old, page.next!]);
          }}
        />
      ) : null}
      {active && selected && (
        <ReadingDialog
          sheet
          title={rowTitle(selected.row)}
          onClose={() => select(undefined)}
        >
          <div className="coast-tools coast-card-source">
            <p>{selected.row.show}</p>
            {(merged.get(selected.row.key)?.ready ?? 0) > 0 ? (
              <button
                className="coast-sheet-done"
                onClick={() => {
                  select(undefined);
                  void open(selected.row, selected.button);
                }}
              >
                Review cards · {merged.get(selected.row.key)?.ready}
              </button>
            ) : (
              <p>No cards due.</p>
            )}
            <EpisodeSuggestions
              key={selected.episode.id}
              episode={selected.episode}
              initialCount={size}
              onSaved={() => onAdded?.()}
            />
          </div>
        </ReadingDialog>
      )}
    </section>
  );
}
