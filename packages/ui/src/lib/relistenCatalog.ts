import { useCallback, useEffect, useMemo, useState } from "react";
import { api, daemonApi, drive } from "./instances";
import { accountScope, guardAccount } from "./accountSubject";
import { useAppLang } from "./appLang";
import { useAudioSync } from "./audioSyncSettings";
import { computerLibrary } from "./libraryReads";
import { getLibraryRevision, useLibraryRevision } from "./libraryRevision";
import {
  nativeEpisodeDownloads,
  type DownloadCursor,
} from "./episodeDownloads";
import {
  assembleDriveEpisodes,
  driveLibraryEpisode,
  episodeKey,
  fullIdentity,
  type DriveEpisode,
  type LibraryEpisode,
} from "./driveLibrary";
import type { DriveFile } from "./drive";
import { buildShowLibrary, singleEpisodeId } from "./showLibrary";
import { showGroups, showKeyOf } from "./episodeDisplay";

// Drive and the desktop service both cap recording summaries at 24.
const LIMIT = 24;
const TTL = 90_000;
type Cursor = {
  desktop?: string;
  drive?: string;
  phone?: DownloadCursor | null;
};
type Page = {
  rows: LibraryEpisode[];
  files: Map<string, DriveFile>;
  next: Cursor;
  seen: Set<string>;
  failed: Cursor;
  loadedAt: number;
};

function identity(lang: string, cloud: boolean) {
  return JSON.stringify([
    api.baseUrl,
    accountScope(api.token),
    daemonApi.baseUrl,
    lang,
    cloud,
    getLibraryRevision(),
  ]);
}
let shelf: { key: string; page?: Page; loading?: Promise<Page> } | undefined;
const series = new Map<
  string,
  {
    time: number;
    promise: Promise<DriveEpisode[]>;
    data?: DriveEpisode[];
  }
>();
export function clearRelistenCatalog() {
  shelf = undefined;
  series.clear();
}

// Only the shelf uses these lightweight summaries. Playable episodes are
// assembled from verified audio/sidecar pairs after selecting a show.
function preview(file: DriveFile): LibraryEpisode | undefined {
  const props = file.appProperties;
  if (!props?.saviCaptureId) return;
  const ids = fullIdentity(file);
  const id = ids.saviEpisodeId ?? props.saviEpisodeId ?? props.saviCaptureId;
  return {
    id,
    captureId: ids.saviCaptureId ?? props.saviCaptureId,
    source: "drive",
    title: props.saviTitle ?? id,
    lang: props.saviLang ?? null,
    createdAtMs: Date.parse(file.createdTime ?? "") || null,
    show: props.saviShow,
    showId: props.saviShowId,
    durationMs: Number(props.saviDurationMs ?? 0),
    lineCount: Number(props.saviLineCount ?? 0),
    takeCount: 1,
  };
}

async function pageOfShows(
  lang: string,
  cloud: boolean,
  prior?: Page,
  retry = false,
): Promise<Page> {
  const check = guardAccount(api);
  const host = nativeEpisodeDownloads();
  const cursor = retry ? prior?.failed : prior?.next;
  const [desktop, remote, phone] = await Promise.allSettled([
    daemonApi.hasBaseUrl && (!cursor || cursor.desktop !== undefined)
      ? daemonApi
          .recentRecordings(lang, LIMIT, cursor?.desktop || undefined)
          .catch(async (error) => {
            if (![404, 405].includes(error?.status)) throw error;
            const { episodes } = await computerLibrary();
            return {
              episodes: episodes.filter((ep) => !ep.lang || ep.lang === lang),
              next: null,
            };
          })
      : undefined,
    cloud && (!cursor || cursor.drive !== undefined)
      ? drive.recentRecordingAudio(lang, LIMIT, cursor?.drive || undefined)
      : undefined,
    !cursor || cursor.phone !== undefined
      ? host?.recent?.(lang, LIMIT, cursor?.phone ?? undefined)
      : undefined,
  ]);
  check();
  const rows = new Map(prior?.rows.map((ep) => [episodeKey(ep), ep]));
  const files = new Map(prior?.files);
  const next: Cursor = retry ? { ...prior?.next } : {};
  const failed: Cursor = retry ? {} : { ...prior?.failed };
  if (remote.status === "fulfilled") {
    for (const file of remote.value?.files ?? []) {
      const ep = preview(file);
      if (!ep) continue;
      const key = episodeKey(ep);
      if (!rows.has(key)) rows.set(key, ep);
      files.set(key, file);
    }
    if (remote.value?.nextPageToken) next.drive = remote.value.nextPageToken;
  } else failed.drive = cursor?.drive ?? "";
  if (phone.status === "fulfilled") {
    for (const item of phone.value?.episodes ?? []) {
      const ep = driveLibraryEpisode(item);
      if (rows.get(episodeKey(ep))?.source !== "daemon")
        rows.set(episodeKey(ep), ep);
    }
    if (phone.value?.next) next.phone = phone.value.next;
  } else failed.phone = cursor?.phone ?? null;
  if (desktop.status === "fulfilled") {
    for (const ep of desktop.value?.episodes ?? [])
      rows.set(episodeKey(ep), { ...ep, source: "daemon" });
    if (desktop.value?.next) next.desktop = desktop.value.next;
  } else failed.desktop = cursor?.desktop ?? "";
  // A repeated cursor must not put an automatic reader into a fetch loop.
  // On retry only inspect the sources that actually ran.
  const seen = new Set(prior?.seen);
  for (const source of Object.keys(next) as (keyof Cursor)[]) {
    if (retry && cursor?.[source] === undefined) continue;
    const key = JSON.stringify([source, next[source]]);
    if (seen.has(key)) delete next[source];
    else seen.add(key);
  }
  return {
    seen,
    rows: [...rows.values()],
    files,
    next,
    failed,
    loadedAt: Date.now(),
  };
}

export function loadShows(
  lang: string,
  cloud: boolean,
  mode: "open" | "more" | "retry" = "open",
) {
  const key = identity(lang, cloud);
  if (shelf?.key !== key) shelf = { key };
  const target = shelf;
  if (target.loading) return target.loading;
  const page = target.page;
  if (mode === "open" && page && Date.now() - page.loadedAt < TTL)
    return Promise.resolve(page);
  if (mode === "more" && page && !Object.keys(page.next).length)
    return Promise.resolve(page);
  target.loading = pageOfShows(
    lang,
    cloud,
    mode === "open" ? undefined : page,
    mode === "retry",
  )
    .then((result) => {
      if (mode === "open" && page && Object.keys(result.failed).length)
        return (target.page = { ...page, failed: result.failed });
      return (target.page = result);
    })
    .finally(() => {
      target.loading = undefined;
    });
  return target.loading;
}

export function useRelistenCatalog() {
  const lang = useAppLang(),
    cloud = useAudioSync().enabled;
  useLibraryRevision();
  const key = identity(lang, cloud);
  const [, render] = useState(0);
  const [error, setError] = useState("");
  const page = shelf?.key === key ? shelf.page : undefined;
  const load = useCallback(
    (mode: "open" | "more" | "retry") => {
      if (key !== identity(lang, cloud)) return;
      setError("");
      const promise = loadShows(lang, cloud, mode);
      render((n) => n + 1);
      void promise
        .catch(() => setError("Couldn’t load shows."))
        .finally(() => render((n) => n + 1));
    },
    [key, lang, cloud],
  );
  useEffect(() => {
    load("open");
    const wake = () => {
      if (!document.hidden && key === identity(lang, cloud))
        load(
          shelf?.page && Object.keys(shelf.page.failed).length
            ? "retry"
            : "open",
        );
    };
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [key, load, lang, cloud]);
  const shows = useMemo(() => buildShowLibrary(page?.rows ?? []).shows, [page]);
  return {
    key,
    shows,
    episodes: page?.rows ?? [],
    unwired: !daemonApi.hasBaseUrl,
    loading: !page && !error,
    busy: !!shelf?.loading,
    // A source failure leaves that source in failed. Other sources can
    // still page until exhausted, even while a manual retry is offered.
    more: !error && !!page && Object.keys(page.next).length > 0,
    error:
      error ||
      (page && Object.keys(page.failed).length
        ? "Some recordings are unavailable."
        : ""),
    load,
  };
}

function selection(key: string, lang: string) {
  const page = shelf?.key === identity(lang, true) ? shelf.page : undefined;
  const rows = page?.rows ?? [];
  const groups = showGroups(rows);
  const single = singleEpisodeId(key);
  const group = rows.filter((ep) =>
    single ? ep.id === single : groups.keyFor(ep) === key,
  );
  const files = group.flatMap((ep) => page?.files.get(episodeKey(ep)) ?? []);
  return {
    group,
    files,
    single,
    label: group.length ? (groups.labelFor(group[0]) ?? key) : key,
  };
}

export function savedShowFilter(key: string | undefined, lang: string) {
  if (!key) return;
  const { group, single } = selection(key, lang);
  const folders = new Set(group.map(showKeyOf).filter(Boolean));
  return (row: DriveEpisode) => {
    if (single) return row.episodeId === single;
    const ep = driveLibraryEpisode(row);
    return (
      showGroups([ep]).keyFor(ep) === key ||
      (!ep.showId && folders.has(showKeyOf(ep)))
    );
  };
}

export function cachedShow(key: string, lang: string) {
  return series.get(identity(lang, true) + key)?.data;
}
export function loadShow(key: string, lang: string) {
  const cacheKey = identity(lang, true) + key;
  const existing = series.get(cacheKey);
  if (existing && Date.now() - existing.time < TTL) return existing.promise;
  const { files, single, label } = selection(key, lang);
  const check = guardAccount(api);
  const folders = [
    ...new Set(
      files.flatMap((file) =>
        file.appProperties?.saviEpisodeId?.includes("/")
          ? (file.parents ?? [])
          : [],
      ),
    ),
  ];
  const ids = files.flatMap((file) => file.appProperties?.saviCaptureId ?? []);
  const request = single
    ? drive.listReviewEpisodeFiles(single, ids[0])
    : drive.listShowFiles(key, label, folders, ids);
  const promise = request
    .then((files) => {
      check();
      const data = assembleDriveEpisodes(files);
      if (series.get(cacheKey)?.promise === promise)
        series.set(cacheKey, { time: Date.now(), promise, data });
      return data;
    })
    .catch((error) => {
      if (series.get(cacheKey)?.promise === promise) series.delete(cacheKey);
      throw error;
    });
  if (series.size >= 12) series.delete(series.keys().next().value!);
  series.set(cacheKey, { time: Date.now(), promise, data: existing?.data });
  return promise;
}
