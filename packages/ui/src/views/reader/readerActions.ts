import type { ReadingProgress } from "../../lib/reading";

export type ChangeProgress = (
  patch: Partial<ReadingProgress>,
  immediate?: boolean,
) => void;
export type ReaderRun = (
  task: () => Promise<unknown>,
  reportError?: (message: string) => void,
) => Promise<void>;

export function formatReaderTime(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const minutes = String(Math.floor(s / 60)).padStart(2, "0");
  return minutes + ":" + String(s % 60).padStart(2, "0");
}
