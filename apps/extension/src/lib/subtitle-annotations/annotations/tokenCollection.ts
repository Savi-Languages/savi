import { Token, Tokenization, TokenizedSubtitleModel } from '@/lib';
import {
    DictionaryTokenSource,
    DictionaryTrack,
    dictionaryTokenSourcePriority,
    externalWordSourcePriority,
    isExternalWordSource,
    TokenMatchStrategy,
    TokenState,
    TokenStatus,
    isWordSource,
} from '@/lib/settings';
import { TokenStatusInfo } from '@/lib/dictionary-db';
import { getTokenStatus, dedupeTokenStatusInfos, isKanaOnly, normalizeToken } from '@/lib/util';
import { Yomitan } from '@/lib/yomitan/yomitan';

/**
 * Contains all information specific to a track
 */
export class TrackState {
    readonly track: number;
    readonly dt: DictionaryTrack;
    readonly yt: Yomitan | undefined;
    readonly ytLastResetAt: number;
    readonly tokenCollectionExact: TokenCollection;
    readonly tokenCollectionLemma: TokenCollection;
    readonly tokenCollectionAny: TokenCollectionArray;
    readonly tokenStates: Map<string, TokenState[]>;
    readonly indexTokenOccurrences: Map<number, Map<string, number>>;

    constructor(track: number, dt: DictionaryTrack) {
        this.track = track;
        this.dt = dt;
        this.yt = undefined;
        this.ytLastResetAt = 0;
        this.tokenCollectionExact = new TokenCollection(this, TokenMatchStrategy.EXACT_FORM_COLLECTED);
        this.tokenCollectionLemma = new TokenCollection(this, TokenMatchStrategy.LEMMA_FORM_COLLECTED);
        this.tokenCollectionAny = new TokenCollectionArray(this, TokenMatchStrategy.ANY_FORM_COLLECTED);
        this.tokenStates = new Map();
        this.indexTokenOccurrences = new Map();
    }

    updateDictionaryTrack(dt: DictionaryTrack) {
        (this.dt as DictionaryTrack) = dt;
    }

    updateYomitan(yt: Yomitan | undefined) {
        (this.yt as Yomitan | undefined) = yt;
    }

    resetYomitan() {
        (this.ytLastResetAt as number) = Date.now();
        if (!this.yt) return;
        this.yt.resetCache();
        this.updateYomitan(undefined);
    }

    /**
     * The logic will need to be revisited if new states are added.
     * It also currently relies on the fact that only local tokens can have states.
     */
    updateTokenStates(normalizedToken: string, states: TokenState[]): void {
        if (!states.length) return;
        const existingStates = this.tokenStates.get(normalizedToken);
        if (!existingStates) {
            this.tokenStates.set(normalizedToken, states);
            return;
        }
        for (const state of states) {
            if (!existingStates.includes(state)) existingStates.push(state);
        }
    }

    /**
     * How to filter based on the dictionaryMatchAcrossScripts setting:
     * If the tokens between subtitles and collection don't ever contain kana (not Japanese) then these checks do nothing.
     * This feature (and multiple lemmas) currently only apply to Japanese but could be expanded for other languages.
     *
     * if dictionaryMatchAcrossScripts:
     *   - Kana subtitles can match kanji in collection, could be homophones but text processing can't handle it so we allow it.
     *   - Kanji subtitles only match with kanji in collection, prevents kana collected matches all kanji homophones.
     * if not dictionaryMatchAcrossScripts:
     *   - Never match across scripts, downside is if kanji is collected kana will need to be collected too.
     *   - Essentially a strict mode where the user needs to collect all script forms of a word.
     */
    private lemmasForScript(trimmedToken: string, lemmas: string[]): string[] {
        const tokenIsKanaOnly = isKanaOnly(trimmedToken);
        if (tokenIsKanaOnly && this.dt.dictionaryMatchAcrossScripts) return lemmas;
        return lemmas.filter((lemma) => isKanaOnly(lemma) === tokenIsKanaOnly);
    }

    async lemmatizeForScript(trimmedToken: string, normalize = true) {
        const rawLemmas = await this.yt!.lemmatize(trimmedToken);
        if (!rawLemmas) return;
        const lemmas = this.lemmasForScript(trimmedToken, rawLemmas);
        return normalize ? lemmas.map(normalizeToken) : lemmas;
    }

    groupingKeysForToken(
        trimmedToken: string,
        lemmas: string[],
        source: DictionaryTokenSource | undefined
    ): { groupingKey: string; lemmasGroupingKey?: string } {
        const groupingKey = trimmedToken;
        let lemmasGroupingKey: string | undefined;

        const strategy =
            source === DictionaryTokenSource.ANKI_SENTENCE
                ? this.dt.dictionaryAnkiSentenceTokenMatchStrategy
                : this.dt.dictionaryTokenMatchStrategy;
        if (
            strategy === TokenMatchStrategy.ANY_FORM_COLLECTED ||
            strategy === TokenMatchStrategy.LEMMA_OR_EXACT_FORM_COLLECTED ||
            strategy === TokenMatchStrategy.LEMMA_FORM_COLLECTED
        ) {
            const groupingLemmas = this.lemmasForScript(trimmedToken, lemmas);
            if (groupingLemmas.length) lemmasGroupingKey = JSON.stringify(Array.from(new Set(groupingLemmas)).sort());
        }

        return { groupingKey, lemmasGroupingKey };
    }
}

/**
 * The processed data from the db.
 */
export interface TokenStatusResult {
    status: TokenStatus;
    source: DictionaryTokenSource;
    normalizedToken?: string; // For ANY_FORM_COLLECTED to prefer exact, then lemma, then any form.
    externalCandidateStatuses?: TokenStatusInfo[];
}

/**
 * The final status after applying strategies.
 */
export interface ResolvedTokenStatusResult {
    status: TokenStatus;
    source?: DictionaryTokenSource;
    externalCandidateStatuses?: TokenStatusInfo[];
}

/**
 * Contains the tokens from the db depending on strategy configured.
 */
export class TokenCollectionBase<T = TokenStatusResult | TokenStatusResult[]> {
    protected readonly collection: Map<string, T>;
    protected readonly ts: TrackState;
    readonly enabled: boolean;
    readonly wordEnabled: boolean;
    readonly sentenceEnabled: boolean;

    constructor(
        ts: TrackState,
        classType:
            | TokenMatchStrategy.EXACT_FORM_COLLECTED
            | TokenMatchStrategy.LEMMA_FORM_COLLECTED
            | TokenMatchStrategy.ANY_FORM_COLLECTED
    ) {
        this.collection = new Map();
        this.ts = ts;
        switch (classType) {
            case TokenMatchStrategy.EXACT_FORM_COLLECTED:
                this.wordEnabled =
                    ts.dt.dictionaryTokenMatchStrategy === TokenMatchStrategy.EXACT_FORM_COLLECTED ||
                    ts.dt.dictionaryTokenMatchStrategy === TokenMatchStrategy.LEMMA_OR_EXACT_FORM_COLLECTED;
                this.sentenceEnabled =
                    ts.dt.dictionaryAnkiSentenceTokenMatchStrategy === TokenMatchStrategy.EXACT_FORM_COLLECTED ||
                    ts.dt.dictionaryAnkiSentenceTokenMatchStrategy === TokenMatchStrategy.LEMMA_OR_EXACT_FORM_COLLECTED;
                break;
            case TokenMatchStrategy.LEMMA_FORM_COLLECTED:
                this.wordEnabled =
                    ts.dt.dictionaryTokenMatchStrategy === TokenMatchStrategy.LEMMA_FORM_COLLECTED ||
                    ts.dt.dictionaryTokenMatchStrategy === TokenMatchStrategy.LEMMA_OR_EXACT_FORM_COLLECTED;
                this.sentenceEnabled =
                    ts.dt.dictionaryAnkiSentenceTokenMatchStrategy === TokenMatchStrategy.LEMMA_FORM_COLLECTED ||
                    ts.dt.dictionaryAnkiSentenceTokenMatchStrategy === TokenMatchStrategy.LEMMA_OR_EXACT_FORM_COLLECTED;
                break;
            case TokenMatchStrategy.ANY_FORM_COLLECTED:
                this.wordEnabled = ts.dt.dictionaryTokenMatchStrategy === TokenMatchStrategy.ANY_FORM_COLLECTED;
                this.sentenceEnabled =
                    ts.dt.dictionaryAnkiSentenceTokenMatchStrategy === TokenMatchStrategy.ANY_FORM_COLLECTED;
                break;
            default:
                throw new Error(`Unsupported TokenMatchStrategy: ${classType}`);
        }
        this.enabled = this.wordEnabled || this.sentenceEnabled;
    }

    get(normalizedKey: string): T | undefined {
        return this.collection.get(normalizedKey);
    }

    delete(normalizedKey: string): boolean {
        return this.collection.delete(normalizedKey);
    }

    addQuery(queryMap: Map<string, string[]>, key: string): void {
        const normalizedKey = normalizeToken(key);
        const queries = queryMap.get(normalizedKey);
        if (queries) {
            if (!queries.includes(key)) queries.push(key); // Send all original forms for backwards compatibility with older extension db lookups
            return;
        }
        if (!this.collection.has(normalizedKey)) queryMap.set(normalizedKey, [key]);
    }

    getAllQueries(queryMap: Map<string, string[]>): string[] {
        return Array.from(queryMap.values()).flat();
    }

    protected tokenStatusResult(
        statuses: TokenStatusInfo[],
        source: DictionaryTokenSource,
        externalCandidateStatuses?: TokenStatusInfo[],
        normalizedToken?: string
    ): TokenStatusResult {
        const candidateStatuses = externalCandidateStatuses ?? statuses;
        return {
            status: getTokenStatus(statuses, this.ts.dt.dictionaryAnkiTreatSuspended),
            source,
            normalizedToken,
            externalCandidateStatuses: candidateStatuses.length ? candidateStatuses : undefined,
        };
    }

    private compareTokenStatusResults(left: TokenStatusResult, right: TokenStatusResult): number {
        const sourcePriority = dictionaryTokenSourcePriority(left.source) - dictionaryTokenSourcePriority(right.source);
        if (sourcePriority !== 0) return sourcePriority;
        const statusPriority = left.status - right.status;
        if (statusPriority !== 0) return statusPriority;
        if (isExternalWordSource(left.source) && isExternalWordSource(right.source)) {
            return externalWordSourcePriority(left.source) - externalWordSourcePriority(right.source);
        }
        return 0;
    }

    protected mergeTokenStatusResults(left: TokenStatusResult, right: TokenStatusResult): TokenStatusResult {
        return {
            ...(this.compareTokenStatusResults(left, right) >= 0 ? left : right),
            externalCandidateStatuses: dedupeTokenStatusInfos([
                ...(left.externalCandidateStatuses ?? []),
                ...(right.externalCandidateStatuses ?? []),
            ]),
        };
    }

    static resolveTokenStatusResults(
        tokenStatusResults: TokenStatusResult[],
        cmp: (tokenStatuses: TokenStatus[]) => TokenStatus = (tokenStatuses) => Math.max(...tokenStatuses)
    ): ResolvedTokenStatusResult {
        const status = cmp(tokenStatusResults.map((result) => result.status));
        const selectedResult = tokenStatusResults.find((result) => result.status === status)!;
        return {
            status: selectedResult.status,
            source: selectedResult.source,
            externalCandidateStatuses: dedupeTokenStatusInfos(
                tokenStatusResults.flatMap((result) => result.externalCandidateStatuses ?? [])
            ),
        };
    }
}

class TokenCollection extends TokenCollectionBase<TokenStatusResult> {
    add(
        statuses: TokenStatusInfo[],
        source: DictionaryTokenSource,
        externalCandidateStatuses: TokenStatusInfo[] | undefined,
        key: string,
        states: TokenState[]
    ): void {
        const normalizedKey = normalizeToken(key);
        this.ts.updateTokenStates(normalizedKey, states);
        const statusResult = this.tokenStatusResult(statuses, source, externalCandidateStatuses);
        const existing = this.collection.get(normalizedKey);
        this.collection.set(
            normalizedKey,
            existing ? super.mergeTokenStatusResults(existing, statusResult) : statusResult
        );
    }

    private resolve(
        normalizedTokens: string[],
        sourceMatches: (source: DictionaryTokenSource) => boolean
    ): TokenStatusResult[] {
        const statusResults: TokenStatusResult[] = [];
        for (const normalizedToken of normalizedTokens) {
            const statusResult = this.collection.get(normalizedToken);
            if (statusResult && sourceMatches(statusResult.source)) statusResults.push(statusResult);
        }
        return statusResults;
    }

    resolveForWord(normalizedTokens: string[]): TokenStatusResult[] {
        if (!this.wordEnabled) return [];
        return this.resolve(normalizedTokens, (source) => isWordSource(source));
    }

    resolveForSentence(normalizedTokens: string[]): TokenStatusResult[] {
        if (!this.sentenceEnabled) return [];
        return this.resolve(normalizedTokens, (source) => !isWordSource(source));
    }
}

class TokenCollectionArray extends TokenCollectionBase<TokenStatusResult[]> {
    add(
        statuses: TokenStatusInfo[],
        source: DictionaryTokenSource,
        externalCandidateStatuses: TokenStatusInfo[] | undefined,
        normalizedKey: string,
        states: TokenState[],
        token: string
    ): void {
        const normalizedToken = normalizeToken(token);
        this.ts.updateTokenStates(normalizedToken, states);
        const statusResult = this.tokenStatusResult(statuses, source, externalCandidateStatuses, normalizedToken);
        const statusResults = this.collection.get(normalizedKey);
        if (!statusResults) {
            this.collection.set(normalizedKey, [statusResult]);
            return;
        }
        const duplicateIndex = statusResults.findIndex((r) => r.normalizedToken === statusResult.normalizedToken);
        if (duplicateIndex === -1) {
            statusResults.push(statusResult);
        } else {
            statusResults[duplicateIndex] = super.mergeTokenStatusResults(statusResults[duplicateIndex], statusResult);
        }
    }

    /**
     * Need to check ANY_FORM_COLLECTED results against dictionaryMatchAcrossScripts explicitly since we never checked
     * the token, only the lemmas. EXACT_FORM_COLLECTED and LEMMA_FORM_COLLECTED looks for an exact match with either the
     * surface form or lemma form so they don't need this extra filtering.
     */
    private getStatusResults(
        normalizedToken: string,
        normalizedLemmas: string[],
        sourceMatches: (source: DictionaryTokenSource) => boolean
    ): TokenStatusResult[] {
        const tokenIsKanaOnly = isKanaOnly(normalizedToken);
        const anyFormStatusResults: TokenStatusResult[] = [];
        for (const normalizedLemma of normalizedLemmas) {
            const statusResults = this.collection.get(normalizedLemma);
            if (!statusResults) continue;
            for (const statusResult of statusResults) {
                if (!sourceMatches(statusResult.source)) continue;
                const collectedTokenIsKanaOnly = isKanaOnly(statusResult.normalizedToken!);
                if (this.ts.dt.dictionaryMatchAcrossScripts) {
                    if (tokenIsKanaOnly || !collectedTokenIsKanaOnly) anyFormStatusResults.push(statusResult);
                } else {
                    if (tokenIsKanaOnly === collectedTokenIsKanaOnly) anyFormStatusResults.push(statusResult);
                }
            }
        }
        return anyFormStatusResults;
    }

    private tokenMatchesKey(normalizedToken: string, normalizedKey: string): boolean {
        return normalizedToken === normalizedKey;
    }

    private tokenMatchesAnyKey(normalizedToken: string, normalizedKeys: string[]): boolean {
        return normalizedKeys.some((normalizedKey) => this.tokenMatchesKey(normalizedToken, normalizedKey));
    }

    private resolve(
        normalizedToken: string,
        lemmas: string[],
        sourceMatches: (source: DictionaryTokenSource) => boolean,
        exactPriority: boolean | null
    ): TokenStatusResult[] {
        const statusResults = this.getStatusResults(normalizedToken, lemmas, sourceMatches);
        if (!statusResults.length || exactPriority === null) return statusResults;
        if (exactPriority === true) {
            const exactMatches = statusResults.filter((r) => this.tokenMatchesKey(r.normalizedToken!, normalizedToken));
            if (exactMatches.length) return exactMatches;
            const lemmaMatches = statusResults.filter((r) => this.tokenMatchesAnyKey(r.normalizedToken!, lemmas));
            if (lemmaMatches.length) return lemmaMatches;
        } else if (exactPriority === false) {
            const lemmaMatches = statusResults.filter((r) => this.tokenMatchesAnyKey(r.normalizedToken!, lemmas));
            if (lemmaMatches.length) return lemmaMatches;
            const exactMatches = statusResults.filter((r) => this.tokenMatchesKey(r.normalizedToken!, normalizedToken));
            if (exactMatches.length) return exactMatches;
        }
        return statusResults;
    }

    resolveForWord(normalizedToken: string, lemmas: string[], exactPriority: boolean | null): TokenStatusResult[] {
        if (!this.wordEnabled) return [];
        return this.resolve(normalizedToken, lemmas, (source) => isWordSource(source), exactPriority);
    }

    resolveForSentence(normalizedToken: string, lemmas: string[], exactPriority: boolean | null): TokenStatusResult[] {
        if (!this.sentenceEnabled) return [];
        return this.resolve(normalizedToken, lemmas, (source) => !isWordSource(source), exactPriority);
    }
}

export interface InternalToken extends Token {
    __internal?: boolean;
}

export interface InternalSubtitleModel extends TokenizedSubtitleModel {
    text: string;
    __tokenized?: boolean;
}

export function untokenize(s: InternalSubtitleModel) {
    s.__tokenized = undefined;
    if (s.tokenization) {
        s.tokenization.tokens = s.tokenization.tokens.filter((t) => !(t as InternalToken).__internal);
        if (s.tokenization.tokens.length) {
            s.tokenization.error = undefined;
            for (const [index, { pos, readings }] of s.tokenization.tokens.entries()) {
                s.tokenization.tokens[index] = { pos, readings, states: [] };
            }
        } else {
            s.tokenization = undefined;
        }
    }
    if (s.originalText !== undefined) s.text = s.originalText;
}

export function originalTokenization(tokenization: Tokenization | undefined): Tokenization {
    return {
        tokens:
            tokenization?.tokens
                ?.filter((t) => !(t as InternalToken).__internal)
                .map((t) => ({
                    pos: [t.pos[0], t.pos[1]],
                    readings: t.readings.map((r) => ({ pos: [r.pos[0], r.pos[1]], reading: r.reading })),
                    states: [],
                })) ?? [],
    };
}
