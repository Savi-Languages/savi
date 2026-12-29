import { Progress } from '@/lib';
import { getFullyKnownTokenStatus, TokenStatus } from '@/lib/settings';
import { DictionaryStatisticsRawTrackSnapshot, DictionaryStatisticsSentence } from '@/lib/dictionary-statistics';
import { TokenStatusInfo } from '@/lib/dictionary-db';

/**
 * This file along with its consumers can be freely modified without concern to version
 * mismatch between the extension and app. Changes to the published snapshots however
 * must be made with consideration to backwards compatibility.
 */

export const dictionaryStatisticsFrequencyBuckets = [1000, 2000, 5000, 10000, 20000] as const;
export const minimumComprehensionStatus = TokenStatus.UNKNOWN;
export const fullyKnownTokenStatus = getFullyKnownTokenStatus();
export const comprehensionStatusRange = fullyKnownTokenStatus - minimumComprehensionStatus;

export type DictionaryComprehensionBand = {
    min: number;
    max: number;
    label: string;
    color: string;
    textColor: string;
};

export const dictionaryStatisticsComprehensionBands = [
    { min: 0, max: 60, label: '<60', color: '#c62828', textColor: '#ffffff' },
    { min: 60, max: 70, label: '60+', color: '#ef6c00', textColor: '#ffffff' },
    { min: 70, max: 80, label: '70+', color: '#f9a825', textColor: '#111111' },
    { min: 80, max: 90, label: '80+', color: '#2e7d32', textColor: '#ffffff' },
    { min: 90, max: 95, label: '90+', color: '#1565c0', textColor: '#ffffff' },
    { min: 95, max: 100, label: '95+', color: 'primary.main', textColor: 'primary.contrastText' },
] as DictionaryComprehensionBand[];

export type DictionaryStatisticsSentenceSort = 'index' | 'frequency' | 'occurrences' | 'comprehension';
export const sortCategories: DictionaryStatisticsSentenceSort[] = [
    'index',
    'frequency',
    'occurrences',
    'comprehension',
];

export type DictionaryStatisticsSentenceSortDirection = 'asc' | 'desc';
export const sortDirections: DictionaryStatisticsSentenceSortDirection[] = ['asc', 'desc'];

export interface DictionaryStatisticsSentenceSortState {
    sort: DictionaryStatisticsSentenceSort;
    direction: DictionaryStatisticsSentenceSortDirection;
}

export type DictionaryStatisticsSentenceDialogBucket =
    | {
          kind: 'allKnown';
      }
    | {
          kind: 'uncollected';
          groupIndex: number;
      }
    | {
          kind: 'unknown';
          groupIndex: number;
      };

export interface DictionaryStatisticsTokenStatusCount {
    numUnique: number;
    numOccurrences: number;
}

export type DictionaryStatisticsTokenStatusCounts = Map<TokenStatus, DictionaryStatisticsTokenStatusCount>;
export interface DictionaryStatisticsFrequencyBucketStatusCount {
    numUnique: number;
    numOccurrences: number;
}

export type DictionaryStatisticsFrequencyBucketStatusCounts = Map<
    TokenStatus,
    DictionaryStatisticsFrequencyBucketStatusCount
>;

export interface DictionaryStatisticsSentenceStatusCounts {
    sentence: DictionaryStatisticsSentence;
    statusCounts: DictionaryStatisticsTokenStatusCounts;
    comprehensionPercent: number;
    comprehensionBandIndex: number;
}

export interface DictionaryStatisticsSentenceTotals {
    processedSentenceCount: number;
    totalWords: number;
    totalKnownWords: number;
    statusCounts: DictionaryStatisticsSentenceStatusCounts[];
}

export interface DictionaryStatisticsFrequencyBucket {
    label: string;
    count: number;
    statusCounts: DictionaryStatisticsFrequencyBucketStatusCounts;
    numOccurrences: number;
    percent: number;
}

export interface DictionaryStatisticsSentenceComprehensionPoint {
    sentence: DictionaryStatisticsSentence;
    comprehensionPercent: number;
    comprehensionBandIndex: number;
}

export interface DictionaryStatisticsSentenceBucketEntry {
    sentence: DictionaryStatisticsSentence;
    numConsideredTokens: number;
    numKnownTokens: number;
    numUnknownTokens: number;
    numUncollectedTokens: number;
    lowestFrequency?: number;
    highestOccurrences: number;
    comprehensionPercent: number;
    comprehensionBandIndex: number;
}

export interface DictionaryStatisticsSentenceUncollectedBucket {
    tokenCount: number;
    count: number;
    entries: DictionaryStatisticsSentenceBucketEntry[];
}

export interface DictionaryStatisticsSentenceUnknownBucket {
    tokenCount: number;
    count: number;
    entries: DictionaryStatisticsSentenceBucketEntry[];
}

export interface DictionaryStatisticsSentenceBuckets {
    allKnown: {
        count: number;
        entries: DictionaryStatisticsSentenceBucketEntry[];
    };
    uncollected: DictionaryStatisticsSentenceUncollectedBucket[];
    unknown: DictionaryStatisticsSentenceUnknownBucket[];
}

export interface DictionaryStatisticsRewatchProjection {
    ankiUnknownCardsByDeck?: Record<string, number>;
    ankiLearningOrAboveIsMature?: boolean;
    waniKaniLevel?: number;
}

export type DictionaryStatisticsRewatchProjectionsByTrack = Record<number, DictionaryStatisticsRewatchProjection>;

export interface DictionaryStatisticsAnkiUnknownCardsByDeck {
    deckName: string;
    totalUnknownCards: number;
}

export interface DictionaryStatisticsAnkiDeckProjectionStats {
    deckName: string;
    knownWords: number;
    totalWords: number;
}

export interface DictionaryStatisticsWaniKaniProjectionStats {
    level?: number;
    knownWords: number;
    totalWords: number;
}

export interface DictionaryStatisticsRewatchSnapshot {
    rewatch: number;
    numKnownTokens: number;
    numDictionaryKnownTokens: number;
    knownPercent: number;
    comprehensionPercent: number;
    averageWordsPerSentence: number;
    averageKnownWordsPerSentence: number;
    sentenceTotals: DictionaryStatisticsSentenceTotals;
    statusCounts: DictionaryStatisticsTokenStatusCounts;
    sentenceBuckets: DictionaryStatisticsSentenceBuckets;
    ankiDeckStats: DictionaryStatisticsAnkiDeckProjectionStats[];
    waniKaniStats?: DictionaryStatisticsWaniKaniProjectionStats;
}

export interface DictionaryStatisticsTrackSnapshot {
    track: number;
    progress: Progress;
    progressPercent: number;
    statusColors: Record<TokenStatus, string>;
    numDictionaryKnownTokens: number;
    numDictionaryIgnoredTokens: number;
    numUniqueTokens: number;
    consideredTokens: number;
    numIgnoredTokens: number;
    numIgnoredOccurrences: number;
    numKnownTokens: number;
    knownPercent: number;
    comprehensionPercent: number;
    averageWordsPerSentence: number;
    averageKnownWordsPerSentence: number;
    sentenceTotals: DictionaryStatisticsSentenceTotals;
    sentenceComprehensionPoints: DictionaryStatisticsSentenceComprehensionPoint[];
    allSentenceEntries: DictionaryStatisticsSentenceBucketEntry[];
    statusCounts: DictionaryStatisticsTokenStatusCounts;
    frequencyBuckets: DictionaryStatisticsFrequencyBucket[];
    sentenceBuckets: DictionaryStatisticsSentenceBuckets;
    ankiDeckStats: DictionaryStatisticsAnkiDeckProjectionStats[];
    waniKaniStats?: DictionaryStatisticsWaniKaniProjectionStats;
    rewatchSnapshots: DictionaryStatisticsRewatchSnapshot[];
    totalUnknownAnkiCards: number;
    unknownAnkiCardsByDeck: DictionaryStatisticsAnkiUnknownCardsByDeck[];
}

export interface DictionaryStatisticsAnkiDueCounts {
    today: number;
    tomorrow: number;
    week: number;
}

export type DictionaryStatisticsWaniKaniDueCounts = DictionaryStatisticsAnkiDueCounts;

export interface DictionaryStatisticsAnkiDeckModelSnapshot {
    modelName: string;
    uniqueWords: number;
    frequencyBuckets: DictionaryStatisticsFrequencyBucket[];
}

export interface DictionaryStatisticsAnkiDeckSnapshot {
    deckName: string;
    dueCounts: DictionaryStatisticsAnkiDueCounts;
    suspendedCards: number;
    modelSnapshots: DictionaryStatisticsAnkiDeckModelSnapshot[];
}

export interface DictionaryStatisticsAnkiTrackSnapshot {
    available?: boolean;
    progress?: Progress;
    progressPercent: number;
    dueCounts: DictionaryStatisticsAnkiDueCounts;
    deckSnapshots: DictionaryStatisticsAnkiDeckSnapshot[];
}

export interface DictionaryStatisticsWaniKaniTrackSnapshot {
    available?: boolean;
    dueCounts: DictionaryStatisticsWaniKaniDueCounts;
    uniqueWords: number;
    frequencyBuckets: DictionaryStatisticsFrequencyBucket[];
}

export interface ProcessedTokenSnapshot {
    status: TokenStatus;
    ignored: boolean;
    frequency: number | null;
    numOccurrences: number;
    externalCandidateStatuses?: TokenStatusInfo[];
}
export type ProcessedTokenSnapshots = Map<string, ProcessedTokenSnapshot>;

export interface ProcessedSentenceSnapshot {
    sentence: DictionaryStatisticsSentence;
    tokens: ProcessedTokenSnapshots;
}

export type TokenGrouping = 'surface' | 'lemma';

export type DictionaryStatisticsDictionaryTokens =
    DictionaryStatisticsRawTrackSnapshot['stats']['dictionary']['tokens'];

export interface EvaluatedSentenceSnapshot {
    sentence: DictionaryStatisticsSentence;
    numConsideredTokens: number;
    numKnownTokens: number;
    numUnknownTokens: number;
    numUncollectedTokens: number;
    statusCounts: DictionaryStatisticsTokenStatusCounts;
    consideredTokenKeys: string[];
    uncollectedTokenKeys: string[];
    unknownTokenKeys: string[];
}

export interface DictionaryStatisticsDictionaryCounts {
    numKnownTokens: number;
    numIgnoredTokens: number;
}
