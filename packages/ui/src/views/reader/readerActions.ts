import type { ReadingEncounter } from "../../lib/navigation";
import {
  samePassageTiming,
  type ReadingProgress,
  type ReadingSentence,
} from "../../lib/reading";

export function linkedPassage(
  link: ReadingEncounter | undefined,
  sentence: ReadingSentence | undefined,
  view: {
    location: number;
    listen: boolean;
    playing: boolean;
    waiting: boolean;
  },
) {
  if (
    link &&
    sentence &&
    !view.listen &&
    !view.playing &&
    !view.waiting &&
    link.index === view.location &&
    link.text === sentence.text &&
    (!link.timing || samePassageTiming(link.timing, sentence))
  )
    return link.index;
}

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
