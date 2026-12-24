// Play-time condensation (SV-30 follow-up, founder call): the deliverable now
// keeps the FULL captured audio — cutting to dialogue at capture time
// destroyed episodic context irreversibly — and condensing became a playback
// choice. When the toggle is on, the player jumps over long non-dialogue
// stretches using the sidecar's line windows; when off (the default), the
// episode plays exactly as captured.
//
// The skip rule mirrors what the capture-time condenser used to cut, so the
// toggle sounds like the old condensed episodes: sidecar line windows already
// carry the daemon's ±250 ms PAD_MS, and gaps shorter than the join threshold
// play through rather than machine-gunning the audio.

import { useSyncExternalStore } from "react";
import type { ApiClient } from "./api";

/** Keep in sync with the daemon's `condense::JOIN_GAP_MS`. */
export const SKIP_JOIN_GAP_MS = 1_200;

/** Don't bother seeking distances the pipeline would barely notice. */
const SKIP_EPSILON_MS = 100;

export interface LineWindowLike {
  startMs: number;
  endMs: number;
}

/**
 * Where playback should jump to from `tMs`, or `null` to keep playing:
 * inside a dialogue window, inside a short beat between windows, or past the
 * last window. Windows are merged first so overlapping padding never reads
 * as a gap.
 */
export function skipTarget(
  lines: readonly LineWindowLike[],
  tMs: number,
): number | null {
  if (lines.length === 0) return null;
  const sorted = [...lines].sort((a, b) => a.startMs - b.startMs);
  const merged: Array<{ startMs: number; endMs: number }> = [];
  for (const l of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && l.startMs <= last.endMs + SKIP_JOIN_GAP_MS) {
      // Within the join threshold of the previous window: the beat between
      // them plays through, so for skipping purposes they are one window.
      last.endMs = Math.max(last.endMs, l.endMs);
    } else {
      merged.push({ startMs: l.startMs, endMs: l.endMs });
    }
  }

  const next = merged.find((w) => w.startMs > tMs);
  if (next === undefined) return null; // past the last window
  const inside = merged.some((w) => tMs >= w.startMs && tMs < w.endMs);
  if (inside) return null;
  return next.startMs - tMs > SKIP_EPSILON_MS ? next.startMs : null;
}

// ── The roaming toggle (cloud settings KV, LWW — audioSync pattern) ────────

const SETTING_KEY = "condensedPlayback";

export interface CondensedPlaybackSettings {
  enabled: boolean;
}

/** Off by default: the full episode is the product; condensing is opt-in. */
export const DEFAULT_CONDENSED_PLAYBACK: CondensedPlaybackSettings = {
  enabled: false,
};

let current: CondensedPlaybackSettings = { ...DEFAULT_CONDENSED_PLAYBACK };
let generation = 0;
let choiceGeneration = 0;
export const playbackChoice = () => choiceGeneration;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCondensedPlayback(): CondensedPlaybackSettings {
  return current;
}

function normalize(value: unknown): CondensedPlaybackSettings {
  const v = (value ?? {}) as Partial<CondensedPlaybackSettings>;
  return { enabled: v.enabled === true };
}

/** Load from the cloud (call on sign-in). Failures keep the default — same
 *  code path as offline / opted-out. */
export async function loadCondensedPlayback(
  api: ApiClient,
  settings = api.getSettings("condensedPlayback"),
  active = () => true,
): Promise<"loaded" | "failed" | "stale"> {
  const request = ++generation;
  try {
    const res = await settings;
    if (!active() || request !== generation) return "stale";
    const row = res.settings[SETTING_KEY];
    current = row ? normalize(row.value) : { ...DEFAULT_CONDENSED_PLAYBACK };
    emit();
    return "loaded";
  } catch {
    // Unreachable cloud → keep the default; retried on next load.
    if (!active() || request !== generation) return "stale";
    return "failed";
  }
}

/** Optimistic write-through (LWW). */
export function setCondensedPlayback(api: ApiClient, enabled: boolean): void {
  // A local choice wins over any cloud read that was already in flight.
  generation++;
  const choice = ++choiceGeneration;
  current = { enabled };
  emit();
  void api
    .putSetting(SETTING_KEY, current, Date.now())
    .then(() => {
      if (choice !== choiceGeneration) return;
      generation++;
      current = { enabled };
      emit();
    })
    .catch(() => {
      // A lost write keeps working on this device; the next load reconciles.
    });
}

/** Clear account-scoped state and invalidate a cloud read already in flight. */
export function resetCondensedPlayback(): void {
  generation++;
  choiceGeneration++;
  current = { ...DEFAULT_CONDENSED_PLAYBACK };
  emit();
}

export function useCondensedPlayback(): CondensedPlaybackSettings {
  return useSyncExternalStore(
    subscribe,
    getCondensedPlayback,
    getCondensedPlayback,
  );
}
