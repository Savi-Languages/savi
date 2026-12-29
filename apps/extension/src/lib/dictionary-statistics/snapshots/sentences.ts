import { isTokenStatusKnown, TokenState, TokenStatus } from '@/lib/settings';
import { DictionaryStatisticsSentences } from '@/lib/dictionary-statistics';
import { HAS_LETTER_REGEX } from '@/lib/util';
import type {
    TokenGrouping,
    ProcessedSentenceSnapshot,
    ProcessedTokenSnapshots,
    EvaluatedSentenceSnapshot,
    DictionaryStatisticsSentenceTotals,
    DictionaryStatisticsSentenceBucketEntry,
    DictionaryStatisticsSentenceBuckets,
} from './model';
import {
    mergeTokenSnapshot,
    emptyStatusCounts,
    comprehensionFromStatusOccurrences,
    comprehensionBandIndexForPercent,
    emptySentenceBuckets,
    uncollectedSentenceBucketForCount,
    unknownSentenceBucketForCount,
} from './counts';

export function processSentenceSnapshots(
    sentences: DictionaryStatisticsSentences,
    grouping: TokenGrouping
): ProcessedSentenceSnapshot[] {
    const sentenceSnapshots: ProcessedSentenceSnapshot[] = [];
    for (const sentence of Object.values(sentences).sort((left, right) => left.index - right.index)) {
        const tokens: ProcessedTokenSnapshots = new Map();
        for (const token of sentence.tokenization?.tokens ?? []) {
            const key = grouping === 'lemma' ? (token.lemmasGroupingKey ?? token.groupingKey) : token.groupingKey;
            if (!key) continue;
            const tokenText = sentence.text.substring(token.pos[0], token.pos[1]);
            if (!HAS_LETTER_REGEX.test(tokenText)) continue;
            tokens.set(
                key,
                mergeTokenSnapshot(tokens.get(key), {
                    status: token.status ?? TokenStatus.UNCOLLECTED,
                    ignored: token.states.includes(TokenState.IGNORED),
                    frequency: token.frequency ?? null,
                    numOccurrences: 1,
                    externalCandidateStatuses: token.externalCandidateStatuses,
                })
            );
        }
        sentenceSnapshots.push({ sentence, tokens });
    }
    return sentenceSnapshots;
}

export function surfaceProjectedStatusesForGrouping(
    sentenceSnapshots: ProcessedSentenceSnapshot[],
    projectedStatuses: Map<string, TokenStatus>,
    grouping: TokenGrouping
) {
    const groupedStatuses = new Map<string, TokenStatus>();
    for (const { sentence } of sentenceSnapshots) {
        for (const token of sentence.tokenization?.tokens ?? []) {
            const sourceKey = token.groupingKey;
            const targetKey = grouping === 'lemma' ? (token.lemmasGroupingKey ?? token.groupingKey) : token.groupingKey;
            if (!sourceKey || !targetKey || token.states.includes(TokenState.IGNORED)) continue;
            const projectedStatus = projectedStatuses.get(sourceKey);
            if (projectedStatus === undefined) continue;
            const tokenText = sentence.text.substring(token.pos[0], token.pos[1]);
            if (!HAS_LETTER_REGEX.test(tokenText)) continue;

            groupedStatuses.set(
                targetKey,
                Math.max(groupedStatuses.get(targetKey) ?? projectedStatus, projectedStatus) as TokenStatus
            );
        }
    }
    return groupedStatuses;
}

export function mergeProjectedStatuses(...projectedStatusMaps: Map<string, TokenStatus>[]) {
    const mergedStatuses = new Map<string, TokenStatus>();
    for (const projectedStatuses of projectedStatusMaps) {
        for (const [tokenKey, status] of projectedStatuses.entries()) {
            mergedStatuses.set(tokenKey, Math.max(mergedStatuses.get(tokenKey) ?? status, status) as TokenStatus);
        }
    }
    return mergedStatuses;
}

export function mergeSentenceTokenSnapshots(sentenceSnapshots: ProcessedSentenceSnapshot[]): ProcessedTokenSnapshots {
    const tokens: ProcessedTokenSnapshots = new Map();
    for (const { tokens: sentenceTokens } of sentenceSnapshots) {
        for (const [key, token] of sentenceTokens.entries())
            tokens.set(key, mergeTokenSnapshot(tokens.get(key), token));
    }
    return tokens;
}

export function evaluateSentenceSnapshot(
    sentenceSnapshot: ProcessedSentenceSnapshot,
    projectedStatuses?: Map<string, TokenStatus>
): EvaluatedSentenceSnapshot {
    const statusCounts = emptyStatusCounts();
    let numConsideredTokens = 0;
    let numKnownTokens = 0;
    let numUnknownTokens = 0;
    let numUncollectedTokens = 0;
    const consideredTokenKeys: string[] = [];
    const uncollectedTokenKeys: string[] = [];
    const unknownTokenKeys: string[] = [];

    for (const [tokenKey, token] of sentenceSnapshot.tokens.entries()) {
        if (token.ignored) continue;

        const status = Math.max(projectedStatuses?.get(tokenKey) ?? token.status, token.status) as TokenStatus;
        numConsideredTokens += 1;
        consideredTokenKeys.push(tokenKey);
        const count = statusCounts.get(status)!;
        count.numUnique += 1;
        count.numOccurrences += token.numOccurrences;

        if (isTokenStatusKnown(status)) {
            numKnownTokens += 1;
            continue;
        }
        if (status === TokenStatus.UNKNOWN) {
            numUnknownTokens += 1;
            unknownTokenKeys.push(tokenKey);
            continue;
        }
        if (status === TokenStatus.UNCOLLECTED) {
            numUncollectedTokens += 1;
            uncollectedTokenKeys.push(tokenKey);
        }
    }

    return {
        sentence: sentenceSnapshot.sentence,
        numConsideredTokens,
        numKnownTokens,
        numUnknownTokens,
        numUncollectedTokens,
        statusCounts,
        consideredTokenKeys,
        uncollectedTokenKeys,
        unknownTokenKeys,
    };
}

export function sentenceTotals(sentenceSnapshots: EvaluatedSentenceSnapshot[]): DictionaryStatisticsSentenceTotals {
    const totalWords = sentenceSnapshots.reduce(
        (sum, sentenceSnapshot) => sum + sentenceSnapshot.numConsideredTokens,
        0
    );
    const totalKnownWords = sentenceSnapshots.reduce(
        (sum, sentenceSnapshot) => sum + sentenceSnapshot.numKnownTokens,
        0
    );

    return {
        processedSentenceCount: sentenceSnapshots.length,
        totalWords,
        totalKnownWords,
        statusCounts: sentenceSnapshots.map((sentenceSnapshot) => {
            const comprehensionPercent = comprehensionFromStatusOccurrences(sentenceSnapshot.statusCounts);
            return {
                sentence: sentenceSnapshot.sentence,
                statusCounts: sentenceSnapshot.statusCounts,
                comprehensionPercent,
                comprehensionBandIndex: comprehensionBandIndexForPercent(comprehensionPercent),
            };
        }),
    };
}

function sentenceBucketEntry(
    sentenceSnapshot: EvaluatedSentenceSnapshot,
    relevantTokenKeys: string[],
    tokens: ProcessedTokenSnapshots
): DictionaryStatisticsSentenceBucketEntry {
    let lowestFrequency: number | undefined;
    let highestOccurrences = 0;

    for (const tokenKey of relevantTokenKeys) {
        const token = tokens.get(tokenKey); // Using global counts is more accurate but filtered views may have 3 sentences with a token above 4 sentences with another token
        if (!token || token.ignored) continue;

        if (token.frequency != null && (lowestFrequency === undefined || token.frequency < lowestFrequency)) {
            lowestFrequency = token.frequency;
        }

        if (token.numOccurrences > highestOccurrences) highestOccurrences = token.numOccurrences;
    }

    const comprehensionPercent = comprehensionFromStatusOccurrences(sentenceSnapshot.statusCounts);

    return {
        sentence: sentenceSnapshot.sentence,
        numConsideredTokens: sentenceSnapshot.numConsideredTokens,
        numKnownTokens: sentenceSnapshot.numKnownTokens,
        numUnknownTokens: sentenceSnapshot.numUnknownTokens,
        numUncollectedTokens: sentenceSnapshot.numUncollectedTokens,
        lowestFrequency,
        highestOccurrences,
        comprehensionPercent,
        comprehensionBandIndex: comprehensionBandIndexForPercent(comprehensionPercent),
    };
}

export function allSentenceEntries(
    sentenceSnapshots: EvaluatedSentenceSnapshot[],
    tokens: ProcessedTokenSnapshots
): DictionaryStatisticsSentenceBucketEntry[] {
    return sentenceSnapshots.map((sentenceSnapshot) =>
        sentenceBucketEntry(sentenceSnapshot, sentenceSnapshot.consideredTokenKeys, tokens)
    );
}

export function buildSentenceBucketData(
    sentenceSnapshots: EvaluatedSentenceSnapshot[],
    tokens: ProcessedTokenSnapshots
): DictionaryStatisticsSentenceBuckets {
    const sentenceBuckets = emptySentenceBuckets();

    for (const sentenceSnapshot of sentenceSnapshots) {
        if (
            sentenceSnapshot.numConsideredTokens &&
            sentenceSnapshot.numKnownTokens === sentenceSnapshot.numConsideredTokens
        ) {
            sentenceBuckets.allKnown.count += 1;
            sentenceBuckets.allKnown.entries.push(
                sentenceBucketEntry(sentenceSnapshot, sentenceSnapshot.consideredTokenKeys, tokens)
            );
        }

        const uncollectedBucket = uncollectedSentenceBucketForCount(
            sentenceBuckets.uncollected,
            sentenceSnapshot.numUncollectedTokens
        );
        if (uncollectedBucket) {
            uncollectedBucket.count += 1;
            uncollectedBucket.entries.push(
                sentenceBucketEntry(sentenceSnapshot, sentenceSnapshot.uncollectedTokenKeys, tokens)
            );

            continue;
        }

        const unknownBucket = unknownSentenceBucketForCount(sentenceBuckets.unknown, sentenceSnapshot.numUnknownTokens);
        if (!unknownBucket) continue;

        unknownBucket.count += 1;
        unknownBucket.entries.push(sentenceBucketEntry(sentenceSnapshot, sentenceSnapshot.unknownTokenKeys, tokens));
    }

    return sentenceBuckets;
}
