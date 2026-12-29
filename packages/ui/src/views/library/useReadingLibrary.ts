import { useEffect, useMemo, useRef, useState } from "react";
import { useTranscriptSync } from "../../lib/transcriptSyncSettings";
import { usePageSnapshot } from "../../lib/usePageSnapshot";
import {
  ReadingRepository,
  readingAccessDenied,
} from "../../lib/readingRepository";
import { latestEpisodeReadings } from "../../lib/episodeReading";
import { readingSample } from "../../lib/readingSample";
import type { ReadingSummary } from "../../lib/reading";
import type { LocalReadingAudio } from "../ReadingAudioStatus";

export function useReadingLibrary({
  details,
  downloads,
}: {
  details: boolean;
  downloads: boolean;
}) {
  const [onlineOnly, setOnlineOnly] = useState<ReadingSummary[]>([]);
  const repository = useMemo(() => new ReadingRepository(), []);
  const [books, setBooks] = usePageSnapshot<ReadingSummary[]>("books", []),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [serviceMissing, setServiceMissing] = useState(false),
    [status, setStatus] = useState(
      books.length ? "" : "Loading your reading library…",
    );
  const loadInFlight = useRef(false);
  const syncQueued = useRef(false);
  const { enabled } = useTranscriptSync();
  const wasEnabled = useRef(enabled);
  const initialLoad = useRef(true);
  const [localAudio, setLocalAudio] = usePageSnapshot<LocalReadingAudio>(
    "audio-ids",
    "checking",
  );
  useEffect(() => {
    if (!details && !downloads) return;
    const ids = books.filter((book) => !book.source).map((book) => book.id);
    if (!ids.length) {
      setLocalAudio(new Set());
      return;
    }
    let active = true;
    void repository.localAudioIds(ids).then(
      (local) => {
        if (active) setLocalAudio(local);
      },
      () => {
        if (active) setLocalAudio("error");
      },
    );
    return () => {
      active = false;
    };
  }, [books, repository, details, downloads]);

  async function load(sync = false) {
    if (loadInFlight.current) {
      if (sync) syncQueued.current = true;
      return;
    }
    loadInFlight.current = true;
    setOnlineOnly([]);
    const first = initialLoad.current;
    initialLoad.current = false;
    let showingPreview = false;
    setLoading(true);
    if (sync) setStatus("Syncing your reading library…");
    setError("");
    try {
      const showCached = (cached: ReadingSummary[]) => {
        showingPreview = true;
        setBooks(latestEpisodeReadings(cached));
        setStatus("");
      };
      if (sync) await repository.syncAll();
      let r = await repository.list(
        first ? showCached : undefined,
        first ? setOnlineOnly : undefined,
      );
      showingPreview = false;
      setBooks(latestEpisodeReadings(r.books));
      if (
        !sync &&
        !r.offline &&
        r.pending &&
        (await repository.syncAll(r.candidates))
      ) {
        r = await repository.list();
        setBooks(latestEpisodeReadings(r.books));
      }
      setOnlineOnly(r.onlineOnly ?? []);
      setServiceMissing(!!r.serviceMissing);
      setStatus(
        r.serviceMissing
          ? "Cloud sync is unavailable. Progress is saved on this device."
          : r.offline
            ? "Offline"
            : "",
      );
    } catch (e) {
      setOnlineOnly([]);
      if (showingPreview || readingAccessDenied(e)) setBooks([]);
      setError(
        e instanceof Error ? e.message : "Could not open your reading library.",
      );
      setStatus("");
    } finally {
      loadInFlight.current = false;
      if (syncQueued.current) {
        syncQueued.current = false;
        void load(true);
      } else setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    const online = () => void load(true);
    const resume = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", resume);
    return () => {
      syncQueued.current = false;
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [repository]);
  useEffect(() => {
    if (enabled && !wasEnabled.current) void load(true);
    wasEnabled.current = enabled;
  }, [enabled]);
  async function restore(id: string) {
    try {
      await repository.open(id);
      await repository.save(id, (current) => ({
        ...current,
        archived: false,
      }));
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  async function addSample(open: (id: string) => void) {
    try {
      const sample = readingSample();
      await repository.add(sample);
      open(sample.id);
    } catch (e) {
      setError(String(e));
    }
  }

  return {
    repository,
    books,
    onlineOnly,
    error,
    loading,
    serviceMissing,
    status,
    localAudio,
    load,
    restore,
    addSample,
  };
}
