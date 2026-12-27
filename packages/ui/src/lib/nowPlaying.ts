// Which episode owns Savi's audio, independent of navigation and app restarts.
// The descriptor is local, durable, and account-scoped. The actual audio is
// intentionally restored paused: launching Savi must never make sound without
// a fresh user gesture.

import { useSyncExternalStore } from "react";
import {
  playerIdentity,
  type DriveEpisode,
  type LibraryEpisode,
} from "./driveLibrary";

export interface NowPlaying {
  episode: LibraryEpisode;
  showKey?: string;
  episodeQueue?: LibraryEpisode[];
  /** Memory-only: a deliberate takeover or auto-next may start immediately. */
  autoPlay?: boolean;
  takeRevision?: number;
}

export interface NowPlayingOptions {
  showKey?: string;
  episodeQueue?: LibraryEpisode[];
  autoPlay?: boolean;
}

export interface NowPlayingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface SavedNowPlaying {
  version: 1;
  episode: LibraryEpisode;
  showKey?: string;
  episodeQueue?: LibraryEpisode[];
}

const KEY_PREFIX = "savi.now-playing:";

function defaultStorage(): NowPlayingStorage | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Some WebKit privacy modes throw while merely reading localStorage.
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isDriveEpisode(value: unknown): value is DriveEpisode {
  if (!isRecord(value)) return false;
  return (
    typeof value.captureId === "string" &&
    typeof value.episodeId === "string" &&
    isNullableString(value.lang) &&
    typeof value.title === "string" &&
    isFiniteNumber(value.lineCount) &&
    isFiniteNumber(value.durationMs) &&
    isNullableString(value.show) &&
    isNullableString(value.showId) &&
    typeof value.audioFileId === "string" &&
    typeof value.sidecarFileId === "string" &&
    (value.subtitlesFileId === null ||
      typeof value.subtitlesFileId === "string") &&
    (value.recapFileId === null || typeof value.recapFileId === "string")
  );
}

function isLibraryEpisode(value: unknown): value is LibraryEpisode {
  if (
    !isRecord(value) ||
    (value.source !== "daemon" && value.source !== "drive")
  )
    return false;
  if (
    typeof value.id !== "string" ||
    typeof value.title !== "string" ||
    !isNullableString(value.lang) ||
    !isFiniteNumber(value.lineCount) ||
    !isFiniteNumber(value.durationMs) ||
    !isFiniteNumber(value.takeCount)
  )
    return false;
  return value.source === "daemon" || isDriveEpisode(value.drive);
}

function parseSaved(raw: string): NowPlaying | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed.version !== 1 ||
      !isLibraryEpisode(parsed.episode)
    ) {
      return null;
    }
    if (parsed.showKey !== undefined && typeof parsed.showKey !== "string")
      return null;
    const episodeQueue =
      Array.isArray(parsed.episodeQueue) &&
      parsed.episodeQueue.every(isLibraryEpisode)
        ? parsed.episodeQueue
        : undefined;
    return {
      episode: parsed.episode,
      ...(typeof parsed.showKey === "string"
        ? { showKey: parsed.showKey }
        : {}),
      ...(episodeQueue ? { episodeQueue } : {}),
    };
  } catch {
    return null;
  }
}

function sameEpisodeDescriptor(a: LibraryEpisode, b: LibraryEpisode): boolean {
  // LibraryEpisode is a persisted data descriptor with no functions or cyclic
  // values. This avoids emitting for equivalent objects while still noticing
  // fresh duration, revision, grouping, and Drive file metadata.
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameQueue(a?: LibraryEpisode[], b?: LibraryEpisode[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((episode, index) => sameEpisodeDescriptor(episode, b[index]));
}

export class NowPlayingStore {
  private readonly storage: NowPlayingStorage | null;
  private readonly current = new Map<string, NowPlaying | null>();
  private readonly listeners = new Set<() => void>();
  private takeRevision = 0;

  constructor(storage?: NowPlayingStorage | null) {
    this.storage = storage === undefined ? defaultStorage() : storage;
  }

  private key(accountId: string): string {
    return KEY_PREFIX + encodeURIComponent(accountId);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private persist(accountId: string, value: NowPlaying): void {
    if (!this.storage) return;
    const saved: SavedNowPlaying = {
      version: 1,
      episode: value.episode,
      ...(value.showKey !== undefined ? { showKey: value.showKey } : {}),
      ...(value.episodeQueue !== undefined
        ? { episodeQueue: value.episodeQueue }
        : {}),
    };
    try {
      this.storage.setItem(this.key(accountId), JSON.stringify(saved));
    } catch {
      // Storage full/private mode: the current process remains usable.
    }
  }

  get(accountId: string): NowPlaying | null {
    if (this.current.has(accountId)) return this.current.get(accountId) ?? null;
    let restored: NowPlaying | null = null;
    if (this.storage) {
      try {
        const raw = this.storage.getItem(this.key(accountId));
        restored = raw === null ? null : parseSaved(raw);
        if (raw !== null && restored === null)
          this.storage.removeItem(this.key(accountId));
      } catch {
        restored = null;
      }
    }
    this.current.set(accountId, restored);
    return restored;
  }

  set(
    accountId: string,
    episode: LibraryEpisode,
    options: NowPlayingOptions = {},
  ): void {
    const previous = this.get(accountId);
    const autoPlay = options.autoPlay === true;
    let next: NowPlaying;
    if (
      previous &&
      playerIdentity(previous.episode) === playerIdentity(episode)
    ) {
      const episodeUnchanged = sameEpisodeDescriptor(previous.episode, episode);
      if (
        episodeUnchanged &&
        previous.showKey === options.showKey &&
        previous.autoPlay === autoPlay &&
        sameQueue(previous.episodeQueue, options.episodeQueue)
      )
        return;
      next = {
        ...previous,
        episode: episodeUnchanged ? previous.episode : episode,
        showKey: options.showKey,
        episodeQueue: options.episodeQueue,
        autoPlay,
      };
    } else {
      next = { episode, ...options, autoPlay };
    }
    this.current.set(accountId, next);
    this.persist(accountId, next);
    this.emit();
  }

  refreshAfterTakeChange(accountId: string, episode: LibraryEpisode): void {
    const previous = this.get(accountId);
    if (
      episode.source !== "daemon" ||
      !previous ||
      playerIdentity(previous.episode) !== playerIdentity(episode)
    )
      return;
    this.current.set(accountId, {
      ...previous,
      autoPlay: false,
      takeRevision: ++this.takeRevision,
    });
    this.emit();
  }

  /**
   * Explicit dismissal is the only action that forgets this account's audio.
   */
  clear(accountId: string): void {
    const previous = this.get(accountId);
    if (this.storage) {
      try {
        this.storage.removeItem(this.key(accountId));
      } catch {
        /* in-memory clear still works */
      }
    }
    this.current.set(accountId, null);
    if (previous !== null) this.emit();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

const store = new NowPlayingStore();

export function setNowPlaying(
  accountId: string,
  episode: LibraryEpisode,
  options: NowPlayingOptions = {},
): void {
  store.set(accountId, episode, options);
}

export function refreshNowPlayingAfterTakeChange(
  accountId: string,
  episode: LibraryEpisode,
): void {
  store.refreshAfterTakeChange(accountId, episode);
}

export function clearNowPlaying(accountId: string): void {
  store.clear(accountId);
}
export function getNowPlaying(accountId: string): NowPlaying | null {
  return store.get(accountId);
}
export function subscribeNowPlaying(listener: () => void): () => void {
  return store.subscribe(listener);
}
export function useNowPlaying(accountId: string): NowPlaying | null {
  return useSyncExternalStore(
    subscribeNowPlaying,
    () => getNowPlaying(accountId),
    () => null,
  );
}

const relistenStops = new Set<() => void>();

// The native Re-listen player has no audio element in the document.
export function registerRelistenStop(stop: () => void): () => void {
  relistenStops.add(stop);
  return () => {
    relistenStops.delete(stop);
  };
}

export function pauseTakePreviews(active: HTMLAudioElement): void {
  for (const audio of document.querySelectorAll<HTMLAudioElement>(
    "audio.take-audio",
  )) {
    if (audio !== active && !audio.paused) audio.pause();
  }
}

export function pauseForTakePreview(active: HTMLAudioElement): void {
  if (active.paused) return;
  relistenStops.forEach((stop) => stop());
  pauseTakePreviews(active);
}
