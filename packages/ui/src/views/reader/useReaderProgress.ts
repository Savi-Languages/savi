import { useEffect, useRef, useState, type RefObject } from "react";
import type { ReadingProgress, ReadingRecord } from "../../lib/reading";
import {
  ReadingPlaybackError,
  type ReadingPlayer,
} from "../../lib/readingPlayer";
import type { ReadingRepository } from "../../lib/readingRepository";
import type { ReaderRun } from "./readerActions";

export function useReaderProgress({
  pending,
  initial,
  repository,
  controller,
  scrollCheckpoint,
  lastAudioSave,
  onCloudPosition,
}: {
  pending: boolean;
  initial: ReadingRecord;
  repository: ReadingRepository;
  controller: RefObject<ReadingPlayer | null>;
  scrollCheckpoint: RefObject<(() => void) | null>;
  lastAudioSave: RefObject<number>;
  onCloudPosition(index: number): void;
}) {
  const doc = initial.document;
  const [record, setRecord] = useState(initial),
    [hasCloudCopy, setHasCloudCopy] = useState(initial.version > 0),
    [error, setError] = useState("");
  const baseline = useRef(initial.progress);
  const progress = useRef(initial.progress),
    saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    mounted = useRef(true),
    confirmedVersion = useRef(initial.version),
    progressRevision = useRef(0);
  async function flush() {
    scrollCheckpoint.current?.();
    const position = controller.current?.checkpointPositionMs;
    if (position !== undefined && position !== progress.current.audioMs) {
      progress.current = { ...progress.current, audioMs: position };
      progressRevision.current++;
    }
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const saved = await repository.save(
      doc.id,
      progress.current,
      baseline,
      "checkpoint",
    );
    void repository
      .sync(doc.id)
      .then((result) => {
        confirmedVersion.current = Math.max(
          confirmedVersion.current,
          result.record.version,
        );
        if (mounted.current && result.record.version > 0) setHasCloudCopy(true);
      })
      .catch((e) => {
        if (mounted.current) setError(String(e));
      });
    if (mounted.current) {
      setRecord({ ...saved.record, progress: progress.current });
      setError("");
    }
    return saved;
  }
  function changeProgress(patch: Partial<ReadingProgress>, immediate = false) {
    progressRevision.current++;
    progress.current = {
      ...progress.current,
      ...patch,
      ...(patch.sentence === undefined ? {} : { lastReadAtMs: Date.now() }),
    };
    setRecord((r) => ({ ...r, progress: progress.current }));
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(
      () =>
        void flush().catch((e) => {
          if (mounted.current) setError(String(e));
        }),
      immediate ? 0 : 750,
    );
  }
  useEffect(() => {
    if (pending) {
      // Opening the chooser is not a new read. Keep the offline checkpoint's
      // time and let a previously acknowledged choice restore its own place.
      const revision = progressRevision.current;
      void repository.sync(doc.id).then(
        (saved) => {
          if (
            mounted.current &&
            revision === progressRevision.current &&
            !saved.pending
          )
            applyCloudProgress(saved.record);
        },
        (e) => {
          if (mounted.current) setError(String(e));
        },
      );
      return;
    }
    changeProgress(
      {
        startedAtMs: progress.current.startedAtMs ?? Date.now(),
        lastReadAtMs: Date.now(),
      },
      true,
    );
  }, [doc.id]);
  function applyCloudProgress(remote: ReadingRecord) {
    const moved =
      remote.progress.sentence !== progress.current.sentence ||
      remote.progress.audioMs !== progress.current.audioMs;
    confirmedVersion.current = remote.version;
    baseline.current = remote.progress;
    progress.current = remote.progress;
    setRecord(remote);
    setHasCloudCopy(remote.version > 0);
    if (!moved) return;
    onCloudPosition(remote.progress.sentence);
    lastAudioSave.current = remote.progress.audioMs;
    controller.current?.restorePosition(remote.progress.audioMs);
  }
  useEffect(() => {
    mounted.current = true;
    const save = () =>
      void flush().catch((e) => {
        if (mounted.current) setError(String(e));
      });
    const refresh = () => {
      controller.current?.tick();
      if (
        document.visibilityState === "hidden" ||
        saveTimer.current ||
        controller.current?.snapshot().playing
      )
        save();
      else {
        const revision = progressRevision.current;
        const idle = () =>
          mounted.current &&
          !saveTimer.current &&
          progressRevision.current === revision &&
          !controller.current?.snapshot().playing &&
          !document.querySelector("dialog[open]");
        if (idle())
          void repository
            .open(doc.id, (remote, progressOnly) => {
              if (
                !idle() ||
                (!progressOnly && remote.version <= confirmedVersion.current)
              )
                return false;
              applyCloudProgress(remote);
              return true;
            })
            .catch((e) => {
              if (mounted.current) setError(String(e));
            });
      }
    };
    // Two readers can remain visible at once. Refresh only an idle
    // capture. Never interrupt playback, edits or a word study dialog.
    const poll =
      doc.source || doc.origin === "device-capture"
        ? window.setInterval(() => {
            if (
              document.hidden ||
              !navigator.onLine ||
              saveTimer.current ||
              controller.current?.snapshot().playing ||
              document.querySelector("dialog[open]")
            )
              return;
            refresh();
          }, 45000)
        : undefined;
    window.addEventListener("pagehide", save);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      mounted.current = false;
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        void flush().catch(() => {
          // The reader has unmounted and has no live error UI.
        });
      }
      window.clearInterval(poll);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [repository, doc.id]);
  const run: ReaderRun = async (task, reportError = setError) => {
    reportError("");
    try {
      await task();
    } catch (e) {
      if (e instanceof ReadingPlaybackError && reportError === setError) return;
      reportError(e instanceof Error ? e.message : String(e));
    }
  };
  function restoreProgress(remote: ReadingRecord) {
    if (!mounted.current) return;
    setError("");
    applyCloudProgress(remote);
  }
  return {
    record,
    hasCloudCopy,
    error,
    setError,
    progress,
    flush,
    changeProgress,
    restoreProgress,
    run,
  };
}
