import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../lib/api";
import type {
  ShelfEpisode,
  ShelfPage,
  ShelfQuery,
} from "../lib/reviewEpisodeShelf";
import LoadingLabel from "./LoadingLabel";
import Icon from "./Icon";
import { navigate } from "../lib/navigation";

const refreshIntervalMs = 60_000;

interface Props {
  lang: string;
  active: boolean;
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
  lang,
  active,
  revision,
  fetchPage,
  openLegacy,
  sync,
  start,
}: Props) {
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const after = cursors[cursors.length - 1];
  const [reload, setReload] = useState(0);
  const [page, setPage] = useState<ShelfPage>();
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
    () => ({ lang, all, q: query, after, limit: 12 }),
    [lang, all, query, after],
  );
  useEffect(() => {
    const term = search.trim();
    if (term === query) return;
    const timeout = window.setTimeout(() => {
      setQuery(term);
      setCursors([]);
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
    setStatus("loading");
    setPreparing(false);
    setMessage("");
    setOpening("");
    requestedAt.current = Date.now();
    fetchPage(pageQuery, controller.signal, () => {
      if (current === version.current) setPreparing(true);
    })
      .then((result) => {
        if (current !== version.current) return;
        if (pageQuery.after && !result.episodes.length) {
          setCursors((old) => old.slice(0, -1));
          return;
        }
        setPage(result);
        setStatus("ready");
      })
      .catch((cause: unknown) => {
        if (current !== version.current) return;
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
    if (!active || status !== "ready" || !focus || !shelf.current) return;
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
        if (pageQuery.after && !result.episodes.length)
          setCursors((old) => old.slice(0, -1));
        else setPage(result);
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
          limit: 24,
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
  const groups = new Map<string, ShelfEpisode[]>();
  for (const episode of page?.episodes ?? []) {
    if (!groups.has(episode.show)) groups.set(episode.show, []);
    groups.get(episode.show)!.push(episode);
  }
  return (
    <section
      ref={shelf}
      hidden={!active}
      aria-label="Episodes"
      aria-busy={status === "loading"}
      className="review-episode-shelf"
    >
      {(status !== "legacy" || opening === "legacy") && (
        <>
          <div className="review-shelf-tools">
            <div
              className="episode-review-filter"
              role="group"
              aria-label="Episode list filter"
            >
              <button
                aria-pressed={!all}
                onClick={() => {
                  setAll(false);
                  setCursors([]);
                }}
              >
                Ready
              </button>
              <button
                aria-pressed={all}
                onClick={() => {
                  setAll(true);
                  setCursors([]);
                }}
              >
                All saved
              </button>
            </div>
            <button
              aria-label={opening === "sync" ? "Syncing episodes" : "Sync now"}
              aria-busy={opening === "sync"}
              title="Sync now"
              className="icon-btn"
              disabled={status === "loading" || !!opening}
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
              {opening === "sync" ? (
                <LoadingLabel>
                  <span className="sr-only">Syncing…</span>
                </LoadingLabel>
              ) : (
                <Icon name="refresh" size={20} />
              )}
            </button>
          </div>
          <input
            type="search"
            aria-label="Find a show or episode"
            placeholder="Find a show or episode"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </>
      )}
      {status === "loading" && page && (
        <p role="status">
          <LoadingLabel>Updating episodes…</LoadingLabel>
        </p>
      )}
      {status === "legacy" ? (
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
                setMessage("Couldn’t open your saved episodes. Try again.");
            } finally {
              if (current === version.current) setOpening("");
            }
          }}
        >
          {opening === "legacy" ? (
            <LoadingLabel>Opening saved episodes…</LoadingLabel>
          ) : (
            "Open saved episodes"
          )}
        </button>
      ) : status === "error" ? (
        <button className="linklike" onClick={() => setReload((n) => n + 1)}>
          Retry episodes
        </button>
      ) : status === "loading" && !page ? (
        <p role="status">
          <LoadingLabel>
            {preparing
              ? "Preparing your saved episodes…"
              : "Loading your episodes…"}
          </LoadingLabel>
        </p>
      ) : groups.size === 0 ? (
        <p className="text-muted">
          {query
            ? "No matching episodes."
            : all
              ? "No saved episodes yet."
              : "No episodes ready to review."}
        </p>
      ) : (
        [...groups].map(([show, episodes]) => (
          <section key={show} aria-label={show}>
            <h2 tabIndex={-1}>{show}</h2>
            <ul>
              {episodes.map((e) => (
                <li key={e.key}>
                  <button
                    type="button"
                    aria-label={
                      `Review ${show}, ${rowTitle(e)}, ${readyCount(e)}` +
                      (e.ready ? "" : ", " + episodeStatus(e))
                    }
                    disabled={!e.ready || !!opening || status === "loading"}
                    onClick={(ev) => void open(e, ev.currentTarget)}
                  >
                    <span>
                      <strong>{rowTitle(e)}</strong>
                      <small>{episodeStatus(e)}</small>
                    </span>
                    {opening === e.show + "|" + e.key ? (
                      <LoadingLabel>Opening…</LoadingLabel>
                    ) : (
                      e.ready > 0 && <span aria-hidden="true">›</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {all && status === "ready" && (
        <a
          href="/relisten"
          className="review-recordings-link"
          onClick={(event) => {
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            navigate({ page: "relisten" });
          }}
        >
          Browse recordings
        </a>
      )}
      {!!message && <p role="alert">{message}</p>}
      {(after || page?.next) && (
        <nav className="review-shelf-pages" aria-label="Episode pages">
          <button
            disabled={!after || status !== "ready"}
            onClick={() => {
              focusAfterLoad.current = "page";
              setCursors((old) => old.slice(0, -1));
            }}
          >
            Previous
          </button>
          <button
            disabled={!page?.next || status !== "ready"}
            onClick={() => {
              if (!page?.next) return;
              focusAfterLoad.current = "page";
              setCursors((old) => [...old, page.next!]);
            }}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}
