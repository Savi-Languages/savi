import { usePageSnapshot } from "./usePageSnapshot";
// The shows grid's view of the library (SV-22).
//
// Deliberately a THIN loader, not an extraction of EpisodeList's: that
// component also owns offline-download state, cached-summary fallback, and
// null-lang auto-tagging, none of which the grid has any use for — it never
// downloads anything and never starts playback. What the two genuinely share
// is the merge + grouping logic, and that already lives in `driveLibrary` and
// `episodeDisplay`, which both call.
//
// (If a third caller ever appears, fold the fetch+refresh below and
// EpisodeList's `load`/`refresh` into one hook then.)

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { withSavedEpisodes } from "./episodeDownloads";
import { useSavedEpisodeLibrary } from "./savedEpisodeLibrary";
import { useAppLang } from "./appLang";
import { useAudioSync } from "./audioSyncSettings";
import { displayTitle, showGroups } from "./episodeDisplay";
import {
  mergeLibrary,
  type DriveEpisode,
  type LibraryEpisode,
} from "./driveLibrary";
import { daemonApi } from "./instances";
import { computerLibrary, driveLibrary } from "./libraryReads";
import { useLibraryRevision } from "./libraryRevision";
import type { EpisodeSummary } from "./types";

/** One show, as the grid draws it. */
export interface ShowEntry {
  /** `showGroups` key — a stable platform id where known, else the folder. */
  key: string;
  label: string;
  episodeCount: number;
  /** Newest episode's `createdAtMs`, or `null` when nothing is timestamped. */
  newestAtMs: number | null;
  /** A representative episode — the newest — for artwork lookup. */
  cover: LibraryEpisode;
}

export interface ShowLibrary {
  /** Every card the grid draws — multi-episode shows AND single-episode cards
   *  for films/flat captures. Nothing is "loose": see buildShowLibrary. */
  shows: ShowEntry[];
  /** Every episode in the current language, flat — grouped or not. The
   *  reviewer needs this to resolve `episode:<id>:line:<n>` provenance back to
   *  a subtitle line, which is a lookup by id and cares nothing for shows. */
  episodes: LibraryEpisode[];
  loading: boolean;
  /** True on hosts with no daemon configured (web) — a different empty state
   *  from "the daemon is down". */
  unwired: boolean;
  error: string | null;
}

/** The synthetic card key for an episode that belongs to no show — a film, or
 *  a flat legacy capture. Prefixed so it can never collide with a real group
 *  key (a platform showId or a show folder). */
const SINGLE_EPISODE_PREFIX = "episode:";

/** The episode id behind a synthetic single-episode card key, or undefined
 *  for a real show key (and the legacy ""/undefined loose sentinels). */
export function singleEpisodeId(
  showKey: string | undefined,
): string | undefined {
  if (showKey === undefined || !showKey.startsWith(SINGLE_EPISODE_PREFIX))
    return undefined;
  const id = showKey.slice(SINGLE_EPISODE_PREFIX.length);
  return id.length > 0 ? id : undefined;
}

/**
 * Group episodes into the cards the shows grid draws. Series group by show as
 * ever; an episode with NO show — a film (the daemon's "Unknown Show"
 * placeholder folder) or a flat legacy id — becomes its own single-episode
 * card titled by the episode, rather than sinking into a loose-episodes
 * bucket. A film is a first-class thing the user watched; "loose" was a
 * storage detail, not a fact about it.
 */
/** Whether a re-listen view should send the user to the desktop app.
 *
 *  `unwired` (no daemon configured — i.e. the web host) is NOT on its own a
 *  reason. With Drive audio sync on, `useShowLibrary` merges the synced half in
 *  regardless of the daemon, and `resolveAudioUrl` plays a drive-sourced
 *  episode without one. RelistenPage used to short-circuit on `unwired` alone
 *  and hid a library the user could already play. Only when BOTH are missing is
 *  there genuinely nothing this host can offer. */
export function needsDesktopForRelisten(
  unwired: boolean,
  audioSyncEnabled: boolean,
): boolean {
  return unwired && !audioSyncEnabled;
}

export function buildShowLibrary(
  inLang: LibraryEpisode[],
  groups = showGroups(inLang),
): {
  shows: ShowEntry[];
} {
  const byKey = new Map<string, LibraryEpisode[]>();
  const ungrouped: LibraryEpisode[] = [];
  for (const ep of inLang) {
    const key = groups.keyFor(ep);
    if (key === null) {
      ungrouped.push(ep);
      continue;
    }
    const list = byKey.get(key);
    if (list) list.push(ep);
    else byKey.set(key, [ep]);
  }

  const shows: ShowEntry[] = [...byKey.entries()].map(([key, eps]) => {
    const sorted = [...eps].sort((a, b) =>
      byNewest(
        { newestAtMs: a.createdAtMs ?? null },
        { newestAtMs: b.createdAtMs ?? null },
      ),
    );
    return {
      key,
      label: groups.labelFor(sorted[0]) ?? key,
      episodeCount: eps.length,
      newestAtMs: sorted[0].createdAtMs ?? null,
      cover: sorted[0],
    };
  });
  for (const ep of ungrouped) {
    shows.push({
      key: `${SINGLE_EPISODE_PREFIX}${ep.id}`,
      label: displayTitle(ep),
      episodeCount: 1,
      newestAtMs: ep.createdAtMs ?? null,
      cover: ep,
    });
  }
  shows.sort((a, b) => byNewest(a, b) || a.label.localeCompare(b.label));

  return { shows };
}

/** Newest first, with an undated episode sorting last rather than first — a
 *  missing timestamp shouldn't masquerade as brand new. */
function byNewest(
  a: { newestAtMs: number | null },
  b: { newestAtMs: number | null },
): number {
  if (a.newestAtMs === b.newestAtMs) return 0;
  if (a.newestAtMs === null) return 1;
  if (b.newestAtMs === null) return -1;
  return b.newestAtMs - a.newestAtMs;
}

const EMPTY_SHOW_LIBRARY: ShowLibrary = {
  shows: [],
  episodes: [],
  loading: false,
  unwired: true,
  error: null,
};

function useShowLibrarySource(enabled = true): ShowLibrary {
  const lang = useAppLang();
  const saved = useSavedEpisodeLibrary(enabled);
  const audioSync = useAudioSync();
  const revision = useLibraryRevision();
  const unwired = !daemonApi.hasBaseUrl;

  const [local, setLocal] = usePageSnapshot<EpisodeSummary[] | null>(
    "library-local",
    null,
  );
  // `null` = the Drive half hasn't answered yet. Tracked separately from its
  // contents because a Drive-synced library legitimately has NO local
  // episodes: the daemon half resolves to [] almost instantly, and treating
  // that as "loaded" painted "Nothing captured yet" for a second before Drive
  // arrived — the flash the founder reported.
  const [driveEps, setDriveEps] = usePageSnapshot<DriveEpisode[] | null>(
    "library-cloud:" + audioSync.enabled,
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const fetchLocal = useCallback(
    (silent: boolean) => {
      if (!enabled) return;
      if (unwired) {
        setLocal([]);
        return;
      }
      if (!silent) setError(null);
      computerLibrary()
        .then((r) => {
          if (alive.current) setLocal(r.episodes);
        })
        .catch((e: unknown) => {
          // A silent refresh keeps the last good list rather than flashing an
          // error at someone who is just sitting on the page.
          if (alive.current && !silent) {
            setLocal([]);
            setError(e instanceof Error ? e.message : String(e));
          }
        });
    },
    [enabled, unwired],
  );

  useEffect(() => {
    if (!enabled) return;
    fetchLocal(false);
  }, [enabled, fetchLocal, revision]);

  // A capture finishing in the browser must show up without navigating away
  // and back; focus catches the tab switch, the interval covers sitting still.
  useEffect(() => {
    if (!enabled) return;
    const onWake = () => {
      if (!document.hidden) fetchLocal(true);
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    const timer = window.setInterval(() => fetchLocal(true), 20_000);
    return () => {
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
      window.clearInterval(timer);
    };
  }, [enabled, fetchLocal]);

  // Drive is best-effort: not connected on this device, or a revoked grant,
  // just leaves the synced half empty.
  useEffect(() => {
    if (!enabled) return;
    if (!audioSync.enabled) {
      setDriveEps([]); // nothing to wait for
      return;
    }
    let on = true;

    let busy = false;
    const refresh = () => {
      if (busy || !on) return;
      busy = true;
      void driveLibrary()
        .then((eps) => {
          if (on) setDriveEps(eps);
        })
        .catch(() => {
          if (on && !driveEps) setDriveEps([]);
        })
        .finally(() => {
          busy = false;
        });
    };
    const wake = () => {
      if (!document.hidden) refresh();
    };
    refresh();
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    const timer = window.setInterval(wake, 20_000);
    return () => {
      on = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [audioSync.enabled, revision]);

  return useMemo(() => {
    if (!enabled) return EMPTY_SHOW_LIBRARY;
    const merged = mergeLibrary(
      local ?? [],
      withSavedEpisodes(driveEps ?? [], saved ?? []),
    );
    // Episodes with no language yet are shown under every language — they're
    // tagged on first open, and hiding them would make them unreachable.
    const inLang = merged.filter((ep) => ep.lang == null || ep.lang === lang);
    const { shows } = buildShowLibrary(inLang);

    // Both halves must answer before an empty library is believable.
    return {
      shows,
      episodes: inLang,
      loading: local === null || driveEps === null || saved === null,
      unwired,
      error,
    };
  }, [enabled, local, driveEps, saved, lang, unwired, error]);
}

const ShowLibraryContext = createContext<ShowLibrary | null>(null);

/** Share the polling library source across the shell and every active page. */
export function ShowLibraryProvider({ children }: { children: ReactNode }) {
  const library = useShowLibrarySource();
  return createElement(
    ShowLibraryContext.Provider,
    { value: library },
    children,
  );
}

export function useShowLibrary(): ShowLibrary {
  const shared = useContext(ShowLibraryContext);
  // Keep a stable hook shape for independently rendered components while the
  // production provider disables this fallback's I/O completely.
  const local = useShowLibrarySource(shared === null);
  return shared ?? local;
}
