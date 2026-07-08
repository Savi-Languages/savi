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
  /** A blocking condition to surface (vault trashed, rate limit, unreachable). */
  note: string | null;
}

let current: DriveSyncStatus = {
  active: false,
  lastCycleAtMs: null,
  lastUploadedAtMs: null,
  waiting: 0,
  note: null,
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
