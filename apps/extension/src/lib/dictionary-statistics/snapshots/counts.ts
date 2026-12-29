import { NUM_TOKEN_STATUSES, TokenStatus } from '@/lib/settings';
import { DictionaryStatisticsWaniKaniSnapshot, REVIEW_DUES } from '@/lib/dictionary-statistics';
import { TokenStatusInfo, WaniKaniTokenStatusInfo } from '@/lib/dictionary-db';
import { dedupeTokenStatusInfos, MS_PER_DAY, utcStartOfToday } from '@/lib/util';
import {
    type DictionaryStatisticsAnkiDueCounts,
    type DictionaryStatisticsWaniKaniDueCounts,
    type DictionaryStatisticsDictionaryTokens,
    dictionaryStatisticsComprehensionBands,
    minimumComprehensionStatus,
    comprehensionStatusRange,
    type DictionaryStatisticsTokenStatusCounts,
    type DictionaryStatisticsSentenceTotals,
    type DictionaryStatisticsSentenceComprehensionPoint,
    type DictionaryStatisticsFrequencyBucketStatusCounts,
    type DictionaryStatisticsSentenceBuckets,
    type DictionaryStatisticsSentenceUncollectedBucket,
    type DictionaryStatisticsSentenceUnknownBucket,
    type ProcessedTokenSnapshot,
} from './model';

export function emptyAnkiDueCounts(): DictionaryStatisticsAnkiDueCounts {
    return {
        today: 0,
        tomorrow: 0,
        week: 0,
    };
}

export function hasCardId(status: TokenStatusInfo): status is TokenStatusInfo & { cardId: number } {
    return status.cardId !== undefined;
}

type WaniKaniTokenStatus = TokenStatusInfo & { waniKani: WaniKaniTokenStatusInfo };
type WaniKaniAssignmentTokenStatus = TokenStatusInfo & {
    waniKani: WaniKaniTokenStatusInfo & { assignmentId: number };
};

export function hasWaniKani(status: TokenStatusInfo): status is WaniKaniTokenStatus {
    return status.waniKani !== undefined;
}

export function hasAssignmentId(status: WaniKaniTokenStatus): status is WaniKaniAssignmentTokenStatus {
    return status.waniKani.assignmentId !== undefined;
}

export function incrementAnkiDueCounts(
    counts: DictionaryStatisticsAnkiDueCounts,
    tokenStatuses: (TokenStatusInfo & { cardId: number })[],
    dueByToday: Set<number>,
    dueByTomorrow: Set<number>,
    dueByWeek: Set<number>
) {
    if (tokenStatuses.some(({ cardId }) => dueByToday.has(cardId))) counts.today += 1;
    if (tokenStatuses.some(({ cardId }) => dueByTomorrow.has(cardId))) counts.tomorrow += 1;
    if (tokenStatuses.some(({ cardId }) => dueByWeek.has(cardId))) counts.week += 1;
}

export function incrementWaniKaniDueCounts(
    counts: DictionaryStatisticsWaniKaniDueCounts,
    tokenStatuses: WaniKaniAssignmentTokenStatus[],
    dueByToday: Set<number>,
    dueByTomorrow: Set<number>,
    dueByWeek: Set<number>
) {
    if (tokenStatuses.some(({ waniKani }) => dueByToday.has(waniKani.assignmentId))) counts.today += 1;
    if (tokenStatuses.some(({ waniKani }) => dueByTomorrow.has(waniKani.assignmentId))) counts.tomorrow += 1;
    if (tokenStatuses.some(({ waniKani }) => dueByWeek.has(waniKani.assignmentId))) counts.week += 1;
}

export function waniKaniDueAssignmentSets(waniKaniSnapshot?: DictionaryStatisticsWaniKaniSnapshot) {
    const dueByToday = new Set<number>();
    const dueByTomorrow = new Set<number>();
    const dueByWeek = new Set<number>();
    if (!waniKaniSnapshot) return { dueByToday, dueByTomorrow, dueByWeek };

    const todayStart = utcStartOfToday();
    const todayEnd = todayStart.getTime() + (REVIEW_DUES[0] + 1) * MS_PER_DAY;
    const tomorrowEnd = todayStart.getTime() + (REVIEW_DUES[1] + 1) * MS_PER_DAY;
    const weekEnd = todayStart.getTime() + REVIEW_DUES[2] * MS_PER_DAY;
    for (const assignment of waniKaniSnapshot.assignments) {
        if (assignment.data.hidden) continue;
        if (waniKaniSnapshot.subjects[assignment.subjectId]?.data.hidden_at) continue;
        const availableAt = assignment.data.available_at;
        if (availableAt === null || availableAt === undefined) continue;
        const availableAtTime = Date.parse(availableAt);
        if (!Number.isFinite(availableAtTime)) continue;
        if (availableAtTime < todayEnd) dueByToday.add(assignment.assignmentId);
        if (availableAtTime < tomorrowEnd) dueByTomorrow.add(assignment.assignmentId);
        if (availableAtTime < weekEnd) dueByWeek.add(assignment.assignmentId);
    }

    return { dueByToday, dueByTomorrow, dueByWeek };
}

export function dictionaryTokenForGroupingKey(
    groupingKey: string,
    dictionaryTokens: DictionaryStatisticsDictionaryTokens
) {
    if (groupingKey in dictionaryTokens) return dictionaryTokens[groupingKey];
    if (groupingKey.startsWith('token:')) return dictionaryTokens[groupingKey.slice('token:'.length)];
    return;
}

export function clampPercent(value: number) {
    return Math.max(0, Math.min(100, value));
}

export function percent(value: number, total: number) {
    return total > 0 ? (value / total) * 100 : 0;
}

export function percentDisplay(value: number) {
    const fractionDigits = value === 100 ? 0 : value > 99 ? 3 : 1;
    return `${value.toFixed(fractionDigits)}%`;
}

export function dictionaryStatisticsComprehensionBandForPercent(value: number) {
    return dictionaryStatisticsComprehensionBands[comprehensionBandIndexForPercent(value)];
}

export function averageDisplay(value: number) {
    return value.toFixed(1);
}

export function countPercentOccurrencesDisplay(count: number, total: number, occurrences: number) {
    return `${count} · ${percentDisplay(percent(count, total))} (${occurrences})`;
}

function averageFromTotals(total: number, count: number) {
    return count > 0 ? total / count : 0;
}

function comprehensionScore(status: TokenStatus): number {
    return (Math.max(status, minimumComprehensionStatus) - minimumComprehensionStatus) / comprehensionStatusRange;
}

export function comprehensionFromStatusOccurrences(statusCounts: DictionaryStatisticsTokenStatusCounts): number {
    let totalOccurrences = 0;
    let comprehensionSum = 0;

    for (let status: TokenStatus = 0; status < NUM_TOKEN_STATUSES; ++status) {
        const numOccurrences = statusCounts.get(status)?.numOccurrences ?? 0;
        totalOccurrences += numOccurrences;
        comprehensionSum += numOccurrences * comprehensionScore(status);
    }

    return totalOccurrences > 0 ? (comprehensionSum / totalOccurrences) * 100 : 0;
}

export function comprehensionBandIndexForPercent(value: number): number {
    const clampedValue = clampPercent(value);
    for (let i = 0; i < dictionaryStatisticsComprehensionBands.length - 1; ++i) {
        if (clampedValue < dictionaryStatisticsComprehensionBands[i].max) return i;
    }
    return dictionaryStatisticsComprehensionBands.length - 1;
}

export function sentenceAveragesFromTotals(sentenceTotals: DictionaryStatisticsSentenceTotals) {
    return {
        averageWordsPerSentence: averageFromTotals(sentenceTotals.totalWords, sentenceTotals.processedSentenceCount),
        averageKnownWordsPerSentence: averageFromTotals(
            sentenceTotals.totalKnownWords,
            sentenceTotals.processedSentenceCount
        ),
    };
}

export function sentenceComprehensionPointsFromSentenceTotals(
    sentenceTotals: DictionaryStatisticsSentenceTotals
): DictionaryStatisticsSentenceComprehensionPoint[] {
    return sentenceTotals.statusCounts.map(({ sentence, comprehensionPercent, comprehensionBandIndex }) => ({
        sentence,
        comprehensionPercent,
        comprehensionBandIndex,
    }));
}

export function sentenceComprehensionPointLabel(point: DictionaryStatisticsSentenceComprehensionPoint) {
    return `#${point.sentence.index + 1} · ${percentDisplay(point.comprehensionPercent)}`;
}

export function sentenceComprehensionXAxisLabels(points: DictionaryStatisticsSentenceComprehensionPoint[]) {
    const total = points.length;
    if (total <= 0) return [{ value: 1, position: 0 }];

    const increment = Math.max(50, Math.ceil(total / 10));
    const values = new Set<number>([1]);
    for (let value = increment; value < total; value += increment) values.add(value);

    const denominator = Math.max(total - 1, 1);
    return Array.from(values)
        .sort((left, right) => left - right)
        .map((value) => ({
            value,
            position: total === 1 ? 0 : ((value - 1) / denominator) * 100,
        }));
}

export function emptyStatusCounts(): DictionaryStatisticsTokenStatusCounts {
    const counts: DictionaryStatisticsTokenStatusCounts = new Map();
    for (let status: TokenStatus = 0; status < NUM_TOKEN_STATUSES; ++status) {
        counts.set(status, {
            numUnique: 0,
            numOccurrences: 0,
        });
    }
    return counts;
}

export function emptyFrequencyBucketStatusCounts(): DictionaryStatisticsFrequencyBucketStatusCounts {
    const counts: DictionaryStatisticsFrequencyBucketStatusCounts = new Map();
    for (let status: TokenStatus = 0; status < NUM_TOKEN_STATUSES; ++status) {
        counts.set(status, {
            numUnique: 0,
            numOccurrences: 0,
        });
    }
    return counts;
}

export function emptySentenceBuckets(): DictionaryStatisticsSentenceBuckets {
    return {
        allKnown: {
            count: 0,
            entries: [],
        },
        uncollected: [
            {
                tokenCount: 1,
                count: 0,
                entries: [],
            },
            {
                tokenCount: 2,
                count: 0,
                entries: [],
            },
        ],
        unknown: [
            {
                tokenCount: 1,
                count: 0,
                entries: [],
            },
            {
                tokenCount: 2,
                count: 0,
                entries: [],
            },
        ],
    };
}

export function uncollectedSentenceBucketForCount(
    sentenceBuckets: DictionaryStatisticsSentenceUncollectedBucket[],
    tokenCount: number
) {
    if (tokenCount <= 0) return;
    return tokenCount === 1 ? sentenceBuckets[0] : sentenceBuckets[1];
}

export function unknownSentenceBucketForCount(
    sentenceBuckets: DictionaryStatisticsSentenceUnknownBucket[],
    tokenCount: number
) {
    if (tokenCount <= 0) return;
    return tokenCount === 1 ? sentenceBuckets[0] : sentenceBuckets[1];
}

export function mergeTokenSnapshot(
    prev: ProcessedTokenSnapshot | undefined,
    curr: ProcessedTokenSnapshot
): ProcessedTokenSnapshot {
    if (!prev) return { ...curr };
    return {
        status: Math.max(prev.status, curr.status),
        ignored: prev.ignored && curr.ignored,
        frequency:
            prev.frequency != null && curr.frequency != null
                ? Math.min(prev.frequency, curr.frequency)
                : (prev.frequency ?? curr.frequency),
        numOccurrences: prev.numOccurrences + curr.numOccurrences,
        externalCandidateStatuses: dedupeTokenStatusInfos([
            ...(prev.externalCandidateStatuses ?? []),
            ...(curr.externalCandidateStatuses ?? []),
        ]),
    };
}
