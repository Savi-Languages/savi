// A tiny reactive snapshot of the desktop Drive upload loop, so the settings
// drawer can SHOW what sync is doing (syncing / waiting for quiescence / last
// synced / blocked) instead of the user guessing why a just-recorded episode
// isn't in Drive yet. The loop (apps/desktop/driveSync.ts) publishes into it;
// the UI reads it via useSyncExternalStore (same shape as appLang).

import { useSyncExternalStore } from "react";

export interface DriveSyncStatus {
  /** A sync cycle is running right now. */
  active: boolean;
  /** Wall-clock of the last completed cycle (any outcome). */
  lastCycleAtMs: number | null;
  /** Wall-clock of the last cycle that actually uploaded/deleted something. */
  lastUploadedAtMs: number | null;
  /** Episodes skipped this cycle because they're mid-capture or within the
   *  quiescence window (recently recorded) — they'll sync on a later cycle. */
  waiting: number;
  /** Episodes fully uploaded and verified in Drive whose LOCAL copies were
   *  kept anyway, because the daemon refuses to discard a multi-take store
   *  (the takes are not in the cloud — see DELETE /v2/episodes/{id}).
   *
   *  Surfaced because it is otherwise invisible: the cycle reports 0 deleted
   *  with no error, retries every minute forever, and the only way to learn
   *  why the disk never shrinks is to read the source. */
  keptLocal: number;
  /** A blocking condition to surface (vault trashed,
     rate limit,
     unreachable). */
  note: string | null;
  /** The one-off fragmented-audio migration (0.30.0). `idle` = nothing to do
   *  or not applicable; `running` = converting; `done` = every file converted.
   *
   *  Surfaced because a migration you cannot observe is a migration you cannot
   *  trust: without this the only evidence it ran was a console line that did
   *  not even print when every file was already fragmented. */
  fragmentMigration: "idle" | "running" | "done";
  /** Files converted by the last migration pass (0 when there was nothing). */
  fragmentConverted: number;
  /** Files the last pass could not convert; non-zero means it will retry. */
  fragmentFailed: number;
}

let current: DriveSyncStatus = {
  active: false,
  lastCycleAtMs: null,
  lastUploadedAtMs: null,
  waiting: 0,
  keptLocal: 0,
  note: null,
  fragmentMigration: "idle",
  fragmentConverted: 0,
  fragmentFailed: 0,
};
const listeners = new Set<() => void>();

export function getDriveSyncStatus(): DriveSyncStatus {
  return current;
}

export function setDriveSyncStatus(patch: Partial<DriveSyncStatus>): void {
  current = { ...current, ...patch };
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDriveSyncStatus(): DriveSyncStatus {
  return useSyncExternalStore(subscribe, getDriveSyncStatus);
}
