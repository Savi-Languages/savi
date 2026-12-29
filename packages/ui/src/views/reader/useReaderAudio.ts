import { useEffect, useState, type RefObject } from "react";
import type { ReadingEncounter } from "../../lib/navigation";
import { useAudioSync } from "../../lib/audioSyncSettings";
import {
  cacheEpisodeReadingAudio,
  resolveEpisodeReadingAudio,
} from "../../lib/episodeReadingLibrary";
import { loadReadingAudio, uploadReadingAudio } from "../../lib/readingAudio";
import type {
  ReadingDocument,
  ReadingProgress,
  ReadingRecord,
} from "../../lib/reading";
import type { ReadingPlayer } from "../../lib/readingPlayer";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../../lib/readingRepository";
import type { ChangeProgress, ReaderRun } from "./readerActions";

export function useReaderAudio({
  encounter,
  doc,
  record,
  repository,
  controller,
  progress,
  changeProgress,
  flush,
  run,
  setError,
  setNotice,
}: {
  encounter?: ReadingEncounter;
  doc: ReadingDocument;
  record: ReadingRecord;
  repository: ReadingRepository;
  controller: RefObject<ReadingPlayer | null>;
  progress: RefObject<ReadingProgress>;
  changeProgress: ChangeProgress;
  flush: () => Promise<unknown>;
  run: ReaderRun;
  setError: (message: string) => void;
  setNotice: (message: string) => void;
}) {
  const [audioUrl, setAudioUrl] = useState(""),
    [audioStatus, setAudioStatus] = useState<string | null>(null),
    [audioRevision, setAudioRevision] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const audioSync = useAudioSync();
  useEffect(() => {
    let alive = true;
    let revoke: (() => void) | undefined;
    setAudioStatus(null);
    const resolve = async () => {
      const copy = encounter?.download;
      if (copy) {
        if (
          copy.scope !== readingAccountScope() ||
          copy.id !== doc.id ||
          copy.scope !== repository.scope
        )
          throw Error("Saved source changed. Reopen it.");
        const url = URL.createObjectURL(copy.audio);
        return { url, revoke: () => URL.revokeObjectURL(url) };
      }
      if (doc.source) return resolveEpisodeReadingAudio(repository, record);
      const durable = await repository.audioSource(doc.id);
      if (readingAccountScope() !== repository.scope)
        throw Error("Account changed. Reopen this book.");
      if (durable) return { url: durable.url };
      const blob = await loadReadingAudio(repository, record);
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      return { url, revoke: () => URL.revokeObjectURL(url) };
    };
    void resolve()
      .then((source) => {
        if (!alive) {
          source?.revoke?.();
          return;
        }
        revoke = source?.revoke;
        setAudioUrl(source?.url ?? "");
        setAudioStatus(
          source ? "" : "Add the audiobook on this device to listen.",
        );
      })
      .catch((e) => {
        if (alive) {
          setAudioUrl("");
          setAudioStatus(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      alive = false;
      revoke?.();
    };
  }, [repository, doc.id, audioRevision, encounter?.download]);
  async function removeLocalAudio() {
    if (doc.source || syncing || !audioUrl) return;
    setSyncing(true);
    await run(async () => {
      if (readingAccountScope() !== repository.scope)
        throw Error("Account changed. Reopen this book.");
      controller.current?.pause();
      await repository.removeLocalAudio(doc.id);
      setAudioUrl("");
      setAudioStatus("Audio removed from this device.");
      setNotice("Audio removed. Your book and progress are still here.");
    });
    setSyncing(false);
  }
  async function replace(file: File | undefined) {
    if (!file) return;
    if (file.size > 500 * 1024 * 1024) {
      setError("Audio must be smaller than 500 MB.");
      return;
    }
    controller.current?.pause();
    await run(async () => {
      await repository.setAudio(doc.id, file);
      setNotice("");
      changeProgress({ audioFileId: null }, true);
      setAudioRevision((n) => n + 1);
    });
  }
  async function cloudAudio() {
    setSyncing(true);
    await run(async () => {
      await flush();
      const id = await uploadReadingAudio(repository, {
        ...record,
        progress: progress.current,
      });
      changeProgress({ audioFileId: id });
      await flush();
      setNotice("Audiobook saved to your Drive.");
    });
    setSyncing(false);
  }
  function restoreAudio() {
    setAudioRevision((revision) => revision + 1);
  }
  function cacheAudio() {
    setSyncing(true);
    void cacheEpisodeReadingAudio(repository, record)
      .then(() => setNotice("Episode audio saved for offline listening."))
      .catch((e) => setError(String(e)))
      .finally(() => setSyncing(false));
  }
  return {
    downloaded: !!encounter?.download,
    url: audioUrl,
    status: audioStatus,
    syncing,
    syncEnabled: audioSync.enabled,
    replace,
    removeLocalAudio,
    restoreAudio,
    cloudAudio,
    cacheAudio,
  };
}
export type ReaderAudio = ReturnType<typeof useReaderAudio>;
