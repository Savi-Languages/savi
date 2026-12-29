import { Token, Tokenization, TokenReading } from '../../model';
import { TokenStatus } from '../../settings/settings';
import { TokenStatusInfo } from '../../dictionary-db';
import { arrayEquals } from '../arrayEquals';

export const areTokenizationsEqual = (a: Tokenization | undefined, b: Tokenization | undefined) => {
    if (a === b) return true;
    if (!a || !b) return false;

    if (a.error !== b.error) return false;
    return arrayEquals(a.tokens, b.tokens, areTokensEqual);
};

type TokenReadingComparators = {
    [K in keyof TokenReading]: (a: TokenReading[K], b: TokenReading[K]) => boolean;
};

const tokenReadingComparators: TokenReadingComparators = {
    pos: (a, b) => arrayEquals(a, b),
    reading: (a, b) => a === b,
} satisfies Required<TokenReadingComparators>;

function compareTokenReadingField<K extends keyof TokenReading>(key: K, a: TokenReading, b: TokenReading): boolean {
    return tokenReadingComparators[key]!(a[key], b[key]);
}

const areTokenReadingsEqual = (a: TokenReading, b: TokenReading) => {
    if (a === b) return true;
    for (const key in tokenReadingComparators) {
        if (!compareTokenReadingField(key as keyof TokenReading, a, b)) {
            return false;
        }
    }
    return true;
};

type TokenComparators = {
    [K in keyof Token]: (a: Token[K], b: Token[K]) => boolean;
};

const tokenComparators: TokenComparators = {
    pos: (a, b) => arrayEquals(a, b),
    states: (a, b) => arrayEquals(a, b),
    status: (a, b) => a === b,
    readings: (a, b) => arrayEquals(a, b, areTokenReadingsEqual),
    frequency: (a, b) => a === b,
    pitchAccent: (a, b) => a === b,
    groupingKey: (a, b) => a === b,
    lemmasGroupingKey: (a, b) => a === b,
    externalCandidateStatuses: (a, b) => arrayEquals(a, b),
} satisfies Required<TokenComparators>;

function compareTokenField<K extends keyof Token>(key: K, a: Token, b: Token): boolean {
    return tokenComparators[key]!(a[key], b[key]);
}

const areTokensEqual = (aToken: Token, bToken: Token) => {
    if (aToken === bToken) return true;
    for (const key in tokenComparators) {
        if (!compareTokenField(key as keyof Token, aToken, bToken)) {
            return false;
        }
    }
    return true;
};

/**
 * We prefer the highest status for a given token (e.g. duplicate anki cards)
 */
export function getTokenStatus(
    statuses: TokenStatusInfo[],
    dictionaryAnkiTreatSuspended: TokenStatus | 'NORMAL'
): TokenStatus {
    if (statuses.length && dictionaryAnkiTreatSuspended !== 'NORMAL') {
        const unsuspended = statuses.filter((status) => !status.suspended);
        if (!unsuspended.length) return dictionaryAnkiTreatSuspended;
        statuses = unsuspended;
    }
    if (statuses.some((c) => c.status === TokenStatus.MATURE)) return TokenStatus.MATURE;
    if (statuses.some((c) => c.status === TokenStatus.YOUNG)) return TokenStatus.YOUNG;
    if (statuses.some((c) => c.status === TokenStatus.GRADUATED)) return TokenStatus.GRADUATED;
    if (statuses.some((c) => c.status === TokenStatus.LEARNING)) return TokenStatus.LEARNING;
    return TokenStatus.UNKNOWN;
}

export function dedupeTokenStatusInfos(statuses: TokenStatusInfo[]): TokenStatusInfo[] | undefined {
    if (!statuses.length) return;
    const seen = new Set<string>();
    const deduped: TokenStatusInfo[] = [];
    for (const status of statuses) {
        const key = JSON.stringify([
            status.cardId,
            status.waniKani?.subjectId,
            status.waniKani?.subjectLevel,
            status.waniKani?.assignmentId,
            status.waniKani?.availableAt,
            status.status,
            status.suspended,
        ]);
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(status);
    }
    return deduped;
}

/**
 * Normalize a string for dictionary lookup, currently only by case folding.
 * If normalization expands from just case folding then the entire annotation and db logic will need
 * to be revisited since Dexie supports case folding natively through anyOfIgnoreCase() but nothing custom.
 */
export function normalizeToken(value: string): string {
    return value.toLowerCase();
}
