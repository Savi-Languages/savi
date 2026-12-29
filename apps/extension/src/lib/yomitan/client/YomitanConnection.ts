import { Fetcher, HttpFetcher } from '@/lib';
import { DictionaryTrack } from '@/lib/settings';
import { AsyncSemaphore, isKanaOnly } from '@/lib/util';
import { coerce, lt, gte } from 'semver';
import {
    type TokenPart,
    type PitchAccentPosition,
    type FrequencyMode,
    TOKENIZE_BATCH_SIZE,
    TERM_ENTRIES_BATCH_SIZE,
    type TokenizeResult,
    YEAR_MONTH_REGEX,
    type TermHeadword,
    type TermFrequency,
    FREQUENCY_MODE_INFERENCE_GROUP_SIZE,
    FREQUENCY_MODE_INFERENCE_RANK_BASED_MATCHES,
} from './types';

export abstract class YomitanConnection {
    protected readonly dt: DictionaryTrack;
    private readonly fetcher: Fetcher;
    protected readonly asyncSemaphore: AsyncSemaphore;
    protected readonly tokenizeCache: Map<string, TokenPart[][]>;
    protected readonly lemmatizeCache: Map<string, string[]>;
    protected readonly frequencyCache: Map<string, number | null>;
    protected readonly pitchAccentCache: Map<string, PitchAccentPosition | null>;
    private readonly frequencyModeInferenceData: Map<string, Map<string, number>>;
    private readonly inferredFrequencyModes: Map<string, FrequencyMode>;
    private readonly lemmaTokenFallback: boolean; // Allow collecting ungrouped segments (no dictionary entry)
    protected readonly tokensWereModified?: (token: string) => void;
    private supportsMecab: boolean;
    private supportsMecabLemma: boolean;
    protected supportsTokenizeFrequency: boolean;
    protected supportsTokenizePronunciations: boolean;
    protected supportsTermEntriesBulk: boolean;
    protected lastCancelledAt: number;
    protected tokenizeBatchSize: number;
    protected tokenizeBatchFailCount: number;
    protected termEntriesBatchSize: number;
    protected termEntriesBatchFailCount: number;

    constructor(
        dictionaryTrack: DictionaryTrack,
        fetcher = new HttpFetcher(),
        options?: { lemmaTokenFallback: boolean; tokensWereModified: (token: string) => void }
    ) {
        this.dt = dictionaryTrack;
        this.fetcher = fetcher;
        this.asyncSemaphore = new AsyncSemaphore({ permits: 1 });
        this.tokenizeCache = new Map();
        this.lemmatizeCache = new Map();
        this.frequencyCache = new Map();
        this.pitchAccentCache = new Map();
        this.frequencyModeInferenceData = new Map();
        this.inferredFrequencyModes = new Map();
        this.lemmaTokenFallback = options?.lemmaTokenFallback ?? false;
        this.tokensWereModified = options?.tokensWereModified;
        this.supportsMecab = false;
        this.supportsMecabLemma = false;
        this.supportsTokenizeFrequency = false;
        this.supportsTokenizePronunciations = false;
        this.supportsTermEntriesBulk = false;
        this.lastCancelledAt = 0;
        this.tokenizeBatchSize = TOKENIZE_BATCH_SIZE;
        this.tokenizeBatchFailCount = 0;
        this.termEntriesBatchSize = TERM_ENTRIES_BATCH_SIZE;
        this.termEntriesBatchFailCount = 0;
    }

    getSupportsMecab(): boolean {
        return this.supportsMecab;
    }

    getSupportsMecabLemma(): boolean {
        return this.supportsMecabLemma;
    }

    getSupportsTermEntriesBulk(): boolean {
        return this.supportsTermEntriesBulk;
    }

    getSupportsBulkFrequency(): boolean {
        if (this.dt.dictionaryYomitanParser === 'scanning-parser') return this.supportsTokenizeFrequency;
        return this.supportsTermEntriesBulk;
    }

    getSupportsBulkPitchAccent(): boolean {
        if (this.dt.dictionaryYomitanParser === 'scanning-parser') return this.supportsTokenizePronunciations;
        return this.supportsTermEntriesBulk;
    }

    resetCache() {
        this.tokenizeCache.clear();
        this.lemmatizeCache.clear();
        this.frequencyCache.clear();
        this.pitchAccentCache.clear();
        this.frequencyModeInferenceData.clear();
        this.inferredFrequencyModes.clear();
        this.lastCancelledAt = Date.now();
    }

    /**
     * Filter MeCab tokenize results to prefer the newest UniDic dictionary when multiple dictionaries are returned.
     * Ensures one TokenizeResult per text index.
     * @param tokenizeRes The array of TokenizeResult from Yomitan's tokenize API.
     * @param parser The parser used (only 'mecab' requires filtering).
     * @returns The filtered array of TokenizeResult.
     */
    protected filterDictionaries(
        tokenizeRes: TokenizeResult[],
        parser: typeof this.dt.dictionaryYomitanParser
    ): TokenizeResult[] {
        if (parser !== 'mecab') return tokenizeRes;

        const preferenceMap = new Map<string, { year: number; month: number }>();
        const preference = (dictionary: string): { year: number; month: number } => {
            const lower = dictionary.toLowerCase();
            if (preferenceMap.has(lower)) return preferenceMap.get(lower)!;
            let year = 1;
            let month = 0;
            if (lower.includes('unidic')) {
                const match = dictionary.match(YEAR_MONTH_REGEX);
                year = match?.groups?.year ? parseInt(match.groups.year) : 2;
                month = match?.groups?.month ? parseInt(match.groups.month) : 0;
            } else if (lower === 'ipadic-neologd') {
                year = 0;
                month = 0;
            }
            preferenceMap.set(lower, { year, month });
            return preferenceMap.get(lower)!;
        };

        const indexDictMap = new Map<number, { res: TokenizeResult; year: number; month: number }>();
        for (const res of tokenizeRes) {
            const curr = indexDictMap.get(res.index);
            const pref = preference(res.dictionary);
            if (!curr || pref.year > curr.year || (pref.year === curr.year && pref.month > curr.month)) {
                indexDictMap.set(res.index, { res, ...pref });
            }
        }
        const results: TokenizeResult[] = [];
        for (const [index, val] of indexDictMap.entries()) results[index] = val.res;
        return results;
    }

    /**
     * Lemmatize a token using Yomitan's termEntries API. There will likely always be edge cases but it should perform
     * well nearly all of the time. Returns the first term and reading lemmas (e.g. kanji and kana for Japanese). Examples:
     * 過ぎる   ->  過ぎる, すぎる
     * 過ぎます ->  過ぎる, すぎる
     * すぎる   ->  過ぎる, すぎる
     * すぎます ->  過ぎる, すぎる
     */
    protected extractLemmas(token: string, entries: TermHeadword[][]): string[] {
        let foundLemma = false; // Only add the first valid lemma
        let lookForKanji = isKanaOnly(token); // Use the first valid kanji form if the token is only Hiragana/Katakana
        const lemmas: string[] = [];
        for (const headwords of entries) {
            for (const headword of headwords) {
                for (const source of headword.sources) {
                    if (source.originalText !== token) continue;
                    if (!source.isPrimary) continue;
                    if (source.matchType !== 'exact') continue;
                    const lemma = source.deinflectedText; // This is either the term or reading, whatever the form of the input is
                    if (lookForKanji && lemma !== headword.term && lemma === headword.reading) {
                        lookForKanji = false;
                        if (!lemmas.includes(headword.term)) lemmas.unshift(headword.term); // e.g. すぎます -> 過ぎる
                    }
                    if (foundLemma) continue;
                    foundLemma = true;
                    if (!lemmas.includes(headword.term)) lemmas.unshift(headword.term);
                    if (!lemmas.includes(headword.reading)) lemmas.push(headword.reading);
                    if (!lemmas.includes(lemma)) lemmas.push(lemma); // Usually redundant but matchSource can be 'sequence' which could be different
                }
            }
        }
        if (!lemmas.length && this.lemmaTokenFallback) lemmas.push(token);
        this.lemmatizeCache.set(token, lemmas);
        return lemmas;
    }

    protected resolveFrequencyMode(token: string, f: TermFrequency): FrequencyMode | undefined {
        if (f.frequencyMode) return f.frequencyMode;

        let frequencies = this.frequencyModeInferenceData.get(f.dictionary);
        if (!frequencies) {
            frequencies = new Map();
            this.frequencyModeInferenceData.set(f.dictionary, frequencies);
        }
        const existingFrequency = frequencies.get(token);
        if (existingFrequency === undefined || f.frequency < existingFrequency) frequencies.set(token, f.frequency);
        return this.inferredFrequencyModes.get(f.dictionary);
    }

    inferFrequencyModesFromTokenOccurrences(tokenOccurrencesByIndex: Map<number, Map<string, number>>): void {
        const occurrencesByToken = new Map<string, number>();
        for (const tokenOccurrences of tokenOccurrencesByIndex.values()) {
            for (const [token, occurrences] of tokenOccurrences.entries()) {
                occurrencesByToken.set(token, (occurrencesByToken.get(token) ?? 0) + occurrences);
            }
        }
        for (const [dictionary, frequencies] of this.frequencyModeInferenceData.entries()) {
            const records: { token: string; frequency: number; occurrences: number }[] = [];
            for (const [token, frequency] of frequencies.entries()) {
                const occurrences = occurrencesByToken.get(token);
                if (occurrences === undefined) continue;
                records.push({ token, frequency, occurrences });
            }
            if (records.length < FREQUENCY_MODE_INFERENCE_GROUP_SIZE * 2) continue;
            const previousFrequencyMode = this.inferredFrequencyModes.get(dictionary);

            const recordsByOccurrences = [...records].sort(
                (left, right) => right.occurrences - left.occurrences || left.frequency - right.frequency
            );
            const mostOccurringWords = recordsByOccurrences.slice(0, FREQUENCY_MODE_INFERENCE_GROUP_SIZE);
            const leastOccurringWords = recordsByOccurrences.slice(-FREQUENCY_MODE_INFERENCE_GROUP_SIZE);
            let rankBasedMatches = 0;
            for (let i = 0; i < FREQUENCY_MODE_INFERENCE_GROUP_SIZE; i++) {
                if (mostOccurringWords[i].frequency < leastOccurringWords[i].frequency) ++rankBasedMatches;
            }
            const frequencyMode =
                rankBasedMatches >= FREQUENCY_MODE_INFERENCE_RANK_BASED_MATCHES ? 'rank-based' : 'occurrence-based';

            if (previousFrequencyMode === frequencyMode) continue;
            console.log(
                `Inferred '${frequencyMode}' for the '${dictionary}' frequency dictionary (previously ${previousFrequencyMode}) based on:`,
                {
                    mostOccurringWords,
                    leastOccurringWords,
                }
            );

            this.inferredFrequencyModes.set(dictionary, frequencyMode);
            if (frequencyMode === 'rank-based') {
                for (const [token, frequency] of frequencies.entries()) {
                    const cachedFrequency = this.frequencyCache.get(token);
                    this.frequencyCache.set(
                        token,
                        cachedFrequency === undefined || cachedFrequency === null
                            ? frequency
                            : Math.min(cachedFrequency, frequency)
                    );
                    this.tokensWereModified?.(token);
                }
            } else if (previousFrequencyMode === 'rank-based') {
                for (const token of frequencies.keys()) {
                    this.frequencyCache.delete(token);
                    this.tokensWereModified?.(token);
                }
            }
        }
    }

    async version(yomitanUrl?: string) {
        const version: string = (await this._executeAction('yomitanVersion', {}, yomitanUrl)).version;
        if (version === '0.0.0.0') {
            if (this.dt.dictionaryYomitanParser === 'mecab') {
                await this.verifyMecabSupport(yomitanUrl);
            } else {
                this.supportsMecab = false;
                this.supportsMecabLemma = false;
            }
            this.supportsTokenizeFrequency = true;
            this.supportsTermEntriesBulk = true;
            return version;
        }
        const semver = coerce(version)?.version;
        if (!semver || lt(semver, '25.12.16')) {
            throw new Error(`Minimum Yomitan version is 25.12.16.0, found ${version}`);
        }
        if (this.dt.dictionaryYomitanParser === 'mecab' && gte(semver, '26.3.9')) {
            await this.verifyMecabSupport(yomitanUrl);
        } else {
            this.supportsMecab = false;
            this.supportsMecabLemma = false;
        }
        if (gte(semver, '26.4.6')) {
            this.supportsTokenizeFrequency = true;
            this.supportsTermEntriesBulk = true;
        } else {
            this.supportsTokenizeFrequency = false;
            this.supportsTermEntriesBulk = false;
        }
        return version;
    }

    private async verifyMecabSupport(yomitanUrl?: string) {
        const text = '思い出せなくなった';
        try {
            const tokenizeResults = this.filterDictionaries(
                await this._executeAction(
                    'tokenize',
                    {
                        text,
                        scanLength: this.dt.dictionaryYomitanScanLength,
                        parser: 'mecab',
                    },
                    yomitanUrl
                ),
                'mecab'
            );
            if (tokenizeResults[0].source !== 'mecab') {
                console.error(
                    `Yomitan did not return MeCab results as expected for '${text}': ${JSON.stringify(tokenizeResults)}`
                );
                this.supportsMecab = false;
                this.supportsMecabLemma = false;
                return;
            }
            const tokenParts = tokenizeResults[0].content[0];
            if (tokenParts.map((p) => p.text).join('') !== '思い出せなく') {
                console.error(
                    `Yomitan MeCab tokenization unexpected for '${text}': ${JSON.stringify(tokenizeResults)}`
                );
                this.supportsMecab = false;
                this.supportsMecabLemma = false;
                return;
            }
            this.supportsMecab = true;
            if (tokenParts[0].lemma !== '思い出す' || tokenParts[0].lemmaReading !== 'おもいだす') {
                console.error(`Yomitan MeCab lemma unexpected for '${text}': ${JSON.stringify(tokenizeResults)}`);
                this.supportsMecabLemma = false;
                return;
            }
            this.supportsMecabLemma = true;
        } catch (e) {
            console.error(`Yomitan MeCab support check failed for '${text}':`, e);
            this.supportsMecab = false;
            this.supportsMecabLemma = false;
        }
    }

    protected async _executeAction(path: string, body: object, yomitanUrl?: string) {
        const json = await this.fetcher.fetch(`${yomitanUrl ?? this.dt.dictionaryYomitanUrl}/${path}`, body);
        if (!json || json === '{}') throw new Error(`Yomitan API error for ${path}: ${json}`);
        return json;
    }
}
