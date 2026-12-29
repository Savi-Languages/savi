import type { RangeWord } from "../../lib/readerDictionary";
import type { ReadingSentence } from "../../lib/reading";
import type { ReadingPreferences } from "../../lib/readingPreferences";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../../lib/readingRepository";
import type { ReadingToken } from "../../lib/readingStudy";
import type { WatchReviewItem } from "../../lib/watchReview";

export type StudyAction =
  | "translate-word"
  | "export"
  | "save"
  | "learn"
  | "known"
  | "play"
  | "word-audio";

export function isReadingAccount(scope: string) {
  try {
    return readingAccountScope() === scope;
  } catch {
    return false;
  }
}

export interface ReviewFacts {
  target: string;
  meaning: string;
  whole: boolean;
}

export function mayClipWord(words: RangeWord[]) {
  return words.some(
    (word) => word.selectedOffset !== undefined || word.uncertainBoundary,
  );
}

export interface StudyProps {
  repository?: ReadingRepository;
  preferences: ReadingPreferences;
  item: WatchReviewItem;
  cardEpisodeId?: string;
  sentence: ReadingSentence;
  passages?: readonly { text: string }[];
  selection: { index: number; sourceIndex?: number; token?: ReadingToken };
  onSelect: (token: ReadingToken) => void;
  tokens: ReadingToken[];
  bookmarked?: boolean;
  onBookmark?: () => void;
  playClip?: (startMs: number, endMs: number) => Promise<void>;
  onClose: () => void;
  onSaved: (message: string) => void;
  contextReady?: boolean;
  loadAudio?: () => Promise<Blob | undefined>;
  onPreferences?: (patch: Partial<ReadingPreferences>) => void;
  onMarkedKnown?: (word: string) => void;
}
