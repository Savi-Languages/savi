import type { ReadingCache } from "./cache";
import type { CachedReading } from "./progress";

export interface EpisodeReadingStorage {
  restore(scope: string, cache: ReadingCache): Promise<void>;
  save(scope: string, book: CachedReading): Promise<void>;
  remove(scope: string, id: string): Promise<void>;
}
export let episodeStorage: EpisodeReadingStorage | undefined;
export function configureEpisodeReadingStorage(storage: EpisodeReadingStorage) {
  episodeStorage = storage;
}
export interface StoredReadingAudio {
  bytes: ArrayBuffer;
  type: string;
}
export interface ReadingAudioSource {
  url: string;
  type: string;
}
export interface ReadingAudioStorage {
  has(scope: string, id: string): Promise<boolean>;
  read(scope: string, id: string): Promise<Blob | undefined>;
  write(
    scope: string,
    id: string,
    audio: Blob | StoredReadingAudio,
  ): Promise<void>;
  remove(scope: string, id: string): Promise<void>;
  source?(scope: string, id: string): Promise<ReadingAudioSource | undefined>;
}
export let configuredAudioStorage: ReadingAudioStorage | undefined;
/** Native hosts install persistent app-files storage before rendering. */
export function configureReadingAudioStorage(
  storage: ReadingAudioStorage | undefined,
): void {
  configuredAudioStorage = storage;
}
