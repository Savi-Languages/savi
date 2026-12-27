import { useEffect, useState } from "react";
import type { DriveEpisode } from "./driveLibrary";
import { nativeEpisodeDownloads } from "./episodeDownloads";
import { useLibraryRevision } from "./libraryRevision";
/** Saved native files are independent of Drive's connection and sync toggle. */
export function useSavedEpisodeLibrary(
  filter?: boolean | ((episode: DriveEpisode) => boolean),
): DriveEpisode[] | null {
  const enabled = filter !== false;
  const matches = typeof filter === "function" ? filter : undefined;
  const host = nativeEpisodeDownloads(),
    revision = useLibraryRevision();
  const [saved, setSaved] = useState<DriveEpisode[] | null>(
    enabled && host?.list ? null : [],
  );
  useEffect(() => {
    if (!enabled) {
      setSaved([]);
      return;
    }
    if (!host?.list) {
      setSaved([]);
      return;
    }
    let active = true,
      busy = false;
    const refresh = () => {
      if (busy || !active) return;
      busy = true;
      void host.list!(matches)
        .then((eps) => {
          if (active) setSaved(eps);
        })
        .catch(() => {
          if (active) setSaved((previous) => previous ?? []);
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
    const timer = window.setInterval(wake, 20000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [host, revision, matches, enabled]);
  return saved;
}
