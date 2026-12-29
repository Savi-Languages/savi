import { DictionaryStatisticsSentenceBucketEntry } from '@/lib/dictionary-statistics';

export interface SentenceDialogState {
    title: string;
    subtitles: string[];
    entries: DictionaryStatisticsSentenceBucketEntry[];
    totalSentences: number;
    miningEnabled: boolean;
    highlightedSentenceIndex?: number;
}
