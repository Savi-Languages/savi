import { HAS_LETTER_REGEX, inBatches } from '@/lib/util';
import { YomitanConnection } from './YomitanConnection';
import {
    type TermEntriesResult,
    type TermDictionaryEntry,
    TERM_ENTRIES_DEBOUNCE_MS,
    type PitchAccentPosition,
    BATCH_FAIL_THRESHOLD,
} from './types';

export abstract class TermDictionary extends YomitanConnection {
    async lemmatize(token: string, yomitanUrl?: string): Promise<string[] | undefined> {
        let lemmas = this.lemmatizeCache.get(token);
        if (lemmas) return lemmas;
        if (!HAS_LETTER_REGEX.test(token)) {
            this.lemmatizeCache.set(token, []);
            this.frequencyCache.set(token, null);
            this.pitchAccentCache.set(token, null);
            return [];
        }
        const now = Date.now();
        const semaphoreId = await this.asyncSemaphore.acquire(1);
        try {
            lemmas = this.lemmatizeCache.get(token);
            if (lemmas) return lemmas;
            if (now < this.lastCancelledAt) return;
            const res: TermEntriesResult = await this._executeAction('termEntries', { term: token }, yomitanUrl);
            if (!Array.isArray(res?.dictionaryEntries)) {
                throw new Error(`Unexpected Yomitan termEntries response: ${JSON.stringify(res)}`);
            }
            const dictionaryEntries: TermDictionaryEntry[] = res.dictionaryEntries;
            if (!this.frequencyCache.has(token)) this.extractFrequency(token, dictionaryEntries);
            if (!this.pitchAccentCache.has(token)) this.extractPitchAccent(token, dictionaryEntries);
            return this.extractLemmas(
                token,
                dictionaryEntries.map((entry) => entry.headwords)
            );
        } finally {
            setTimeout(() => this.asyncSemaphore.release(semaphoreId), TERM_ENTRIES_DEBOUNCE_MS);
        }
    }

    /**
     * Get the minimum frequency for a token in a rank-based frequency dictionary using Yomitan's API.
     * This function will return undefined immediately and asynchronously update the cache if tokensWereModified is provided and the token is not in the cache.
     */
    async frequency(token: string, yomitanUrl?: string): Promise<number | undefined | null> {
        const minFrequency = this.frequencyCache.get(token);
        if (minFrequency !== undefined) return minFrequency;
        if (!HAS_LETTER_REGEX.test(token)) {
            this.frequencyCache.set(token, null);
            this.pitchAccentCache.set(token, null);
            this.lemmatizeCache.set(token, []);
            return null;
        }
        if (this.tokensWereModified) {
            void (async () => {
                const now = Date.now();
                const semaphoreId = await this.asyncSemaphore.acquire();
                try {
                    if (this.frequencyCache.has(token)) return;
                    if (now < this.lastCancelledAt) {
                        this.tokensWereModified!(token); // May need to reprocess with the new Yomitan instance
                        return;
                    }
                    const res: TermEntriesResult = await this._executeAction(
                        'termEntries',
                        { term: token },
                        yomitanUrl
                    );
                    if (!Array.isArray(res?.dictionaryEntries)) {
                        throw new Error(`Unexpected Yomitan termEntries response: ${JSON.stringify(res)}`);
                    }
                    const dictionaryEntries: TermDictionaryEntry[] = res.dictionaryEntries;
                    this.extractFrequency(token, dictionaryEntries);
                    if (!this.pitchAccentCache.has(token)) this.extractPitchAccent(token, dictionaryEntries);
                    if (!this.lemmatizeCache.has(token)) {
                        this.extractLemmas(
                            token,
                            dictionaryEntries.map((entry) => entry.headwords)
                        );
                    }
                    this.tokensWereModified!(token);
                } finally {
                    setTimeout(() => this.asyncSemaphore.release(semaphoreId), TERM_ENTRIES_DEBOUNCE_MS);
                }
            })();
            return; // undefined means the caller should call again later
        }

        const now = Date.now();
        const semaphoreId = await this.asyncSemaphore.acquire();
        try {
            const freq = this.frequencyCache.get(token);
            if (freq !== undefined) return freq;
            if (now < this.lastCancelledAt) return;
            const res: TermEntriesResult = await this._executeAction('termEntries', { term: token }, yomitanUrl);
            if (!Array.isArray(res?.dictionaryEntries)) {
                throw new Error(`Unexpected Yomitan termEntries response: ${JSON.stringify(res)}`);
            }
            const dictionaryEntries: TermDictionaryEntry[] = res.dictionaryEntries;
            if (!this.pitchAccentCache.has(token)) this.extractPitchAccent(token, dictionaryEntries);
            if (!this.lemmatizeCache.has(token)) {
                this.extractLemmas(
                    token,
                    dictionaryEntries.map((entry) => entry.headwords)
                );
            }
            return this.extractFrequency(token, dictionaryEntries);
        } finally {
            setTimeout(() => this.asyncSemaphore.release(semaphoreId), TERM_ENTRIES_DEBOUNCE_MS);
        }
    }

    /**
     * Extract the minimum frequency for a token in a rank-based frequency dictionary using Yomitan's termEntries API.
     */
    protected extractFrequency(token: string, entries: TermDictionaryEntry[], preferTermSource = true): number | null {
        let minFrequency: number | null = null;
        for (const entry of entries) {
            const matchingHeadwordIndices = new Set<number>();
            for (const [i, headword] of entry.headwords.entries()) {
                for (const source of headword.sources) {
                    if (source.originalText !== token) continue;
                    if (!source.isPrimary) continue;
                    if (source.matchType !== 'exact') continue;
                    if (source.matchSource !== 'term' && preferTermSource) continue; // Frequency of this exact form, don't promote rare kanji
                    matchingHeadwordIndices.add(headword.headwordIndex ?? i); // requires this.supportsTokenizeFrequency otherwise array index is more accurate than headword.index
                    break;
                }
            }
            if (!matchingHeadwordIndices.size) continue;
            for (const f of entry.frequencies) {
                if (!matchingHeadwordIndices.has(f.headwordIndex)) continue;
                if (!Number.isFinite(f.frequency) || f.frequency <= 0) continue;
                if (this.resolveFrequencyMode(token, f) !== 'rank-based') continue;
                minFrequency = minFrequency === null ? f.frequency : Math.min(minFrequency, f.frequency);
            }
        }
        if (minFrequency === null && preferTermSource) return this.extractFrequency(token, entries, false);
        this.frequencyCache.set(token, minFrequency);
        return minFrequency;
    }

    /**
     * Extract the first pitch accent position for a token using Yomitan's termEntries API.
     * This function will return undefined immediately and asynchronously update the cache if tokensWereModified is provided and the token is not in the cache.
     */
    async pitchAccent(token: string, yomitanUrl?: string): Promise<PitchAccentPosition | undefined | null> {
        const positions = this.pitchAccentCache.get(token);
        if (positions !== undefined) return positions;
        if (!HAS_LETTER_REGEX.test(token)) {
            this.pitchAccentCache.set(token, null);
            this.frequencyCache.set(token, null);
            this.lemmatizeCache.set(token, []);
            return null;
        }
        if (this.tokensWereModified) {
            void (async () => {
                const now = Date.now();
                const semaphoreId = await this.asyncSemaphore.acquire();
                try {
                    if (this.pitchAccentCache.has(token)) return;
                    if (now < this.lastCancelledAt) {
                        this.tokensWereModified!(token); // May need to reprocess with the new Yomitan instance
                        return;
                    }
                    const res: TermEntriesResult = await this._executeAction(
                        'termEntries',
                        { term: token },
                        yomitanUrl
                    );
                    if (!Array.isArray(res?.dictionaryEntries)) {
                        throw new Error(`Unexpected Yomitan termEntries response: ${JSON.stringify(res)}`);
                    }
                    const dictionaryEntries: TermDictionaryEntry[] = res.dictionaryEntries;
                    this.extractPitchAccent(token, dictionaryEntries);
                    if (!this.frequencyCache.has(token)) this.extractFrequency(token, dictionaryEntries);
                    if (!this.lemmatizeCache.has(token)) {
                        this.extractLemmas(
                            token,
                            dictionaryEntries.map((entry) => entry.headwords)
                        );
                    }
                    this.tokensWereModified!(token);
                } finally {
                    setTimeout(() => this.asyncSemaphore.release(semaphoreId), TERM_ENTRIES_DEBOUNCE_MS);
                }
            })();
            return; // undefined means the caller should call again later
        }

        const now = Date.now();
        const semaphoreId = await this.asyncSemaphore.acquire();
        try {
            const positions = this.pitchAccentCache.get(token);
            if (positions !== undefined) return positions;
            if (now < this.lastCancelledAt) return;
            const res: TermEntriesResult = await this._executeAction('termEntries', { term: token }, yomitanUrl);
            if (!Array.isArray(res?.dictionaryEntries)) {
                throw new Error(`Unexpected Yomitan termEntries response: ${JSON.stringify(res)}`);
            }
            const dictionaryEntries: TermDictionaryEntry[] = res.dictionaryEntries;
            if (!this.frequencyCache.has(token)) this.extractFrequency(token, dictionaryEntries);
            if (!this.lemmatizeCache.has(token)) {
                this.extractLemmas(
                    token,
                    dictionaryEntries.map((entry) => entry.headwords)
                );
            }
            return this.extractPitchAccent(token, dictionaryEntries);
        } finally {
            setTimeout(() => this.asyncSemaphore.release(semaphoreId), TERM_ENTRIES_DEBOUNCE_MS);
        }
    }

    /**
     * Extract the first pitch accent position for a token using Yomitan's termEntries API.
     */
    protected extractPitchAccent(token: string, entries: TermDictionaryEntry[]): PitchAccentPosition | null {
        const pitchAccents = new Map<PitchAccentPosition, number>();
        for (const entry of entries) {
            const matchingHeadwordIndices = new Set<number>();
            for (const [i, headword] of entry.headwords.entries()) {
                for (const source of headword.sources) {
                    if (source.originalText !== token) continue;
                    if (!source.isPrimary) continue;
                    if (source.matchType !== 'exact') continue;
                    matchingHeadwordIndices.add(headword.headwordIndex ?? i); // requires this.supportsTokenizeFrequency otherwise array index is more accurate than headword.index
                    break;
                }
            }
            if (!matchingHeadwordIndices.size) continue;
            for (const termPronunciations of entry.pronunciations) {
                if (!matchingHeadwordIndices.has(termPronunciations.headwordIndex)) continue;
                for (const p of termPronunciations.pronunciations) {
                    if (p.type !== 'pitch-accent') continue;
                    pitchAccents.set(p.positions, (pitchAccents.get(p.positions) ?? 0) + 1);
                }
            }
        }
        let maxCount = 0;
        let selected: PitchAccentPosition | null = null;
        for (const [position, count] of pitchAccents.entries()) {
            if (count < maxCount) continue;
            if (count > maxCount) {
                maxCount = count;
                selected = position;
                continue;
            }
            if (typeof position !== 'string' || typeof selected === 'string') continue;
            selected = position; // Prefer the first string result when tied
        }
        this.pitchAccentCache.set(token, selected);
        return selected;
    }

    async termEntriesBulk(
        tokens: string[],
        triggerTokensWereModified: boolean,
        yomitanUrl?: string,
        batchSize = this.termEntriesBatchSize
    ): Promise<void> {
        let batchError = false;
        try {
            const tokensToFetch = new Set<string>();
            for (const token of tokens) {
                if (
                    this.lemmatizeCache.has(token) &&
                    this.frequencyCache.has(token) &&
                    this.pitchAccentCache.has(token)
                ) {
                    continue;
                }
                if (!HAS_LETTER_REGEX.test(token)) {
                    this.lemmatizeCache.set(token, []);
                    this.frequencyCache.set(token, null);
                    this.pitchAccentCache.set(token, null);
                    if (triggerTokensWereModified) this.tokensWereModified?.(token);
                    continue;
                }
                tokensToFetch.add(token);
            }
            if (!tokensToFetch.size) return;

            const now = Date.now();
            const semaphoreId = await this.asyncSemaphore.acquire(2);
            try {
                if (now < this.lastCancelledAt) return;
                for (const token of tokensToFetch) {
                    if (
                        this.lemmatizeCache.has(token) &&
                        this.frequencyCache.has(token) &&
                        this.pitchAccentCache.has(token)
                    ) {
                        tokensToFetch.delete(token);
                    }
                }
                if (!tokensToFetch.size) return;

                await inBatches(
                    Array.from(tokensToFetch),
                    async (terms) => {
                        const res: TermEntriesResult | string = await this._executeAction(
                            'termEntries',
                            { term: terms },
                            yomitanUrl
                        );
                        if (!Array.isArray(res)) {
                            if (typeof res === 'string' && res.includes('exceed')) batchError = true; // {"message":"Message exceeded maximum allowed size of 64MiB."}
                            throw new Error(`Unexpected Yomitan termEntries response: ${JSON.stringify(res)}`);
                        }
                        const dictionaryEntries: TermDictionaryEntry[][] = [];
                        for (const result of res) dictionaryEntries[result.index] = result.dictionaryEntries;
                        for (const [index, token] of terms.entries()) {
                            const entries = dictionaryEntries[index];
                            let modified = false;
                            if (!this.lemmatizeCache.has(token)) {
                                this.extractLemmas(
                                    token,
                                    entries.map((entry) => entry.headwords)
                                );
                                modified = true;
                            }
                            if (!this.frequencyCache.has(token)) {
                                this.extractFrequency(token, entries);
                                modified = true;
                            }
                            if (!this.pitchAccentCache.has(token)) {
                                this.extractPitchAccent(token, entries);
                                modified = true;
                            }
                            if (modified && triggerTokensWereModified) this.tokensWereModified?.(token);
                        }
                    },
                    { batchSize }
                );
            } finally {
                this.asyncSemaphore.release(semaphoreId);
            }
        } catch (e) {
            if (!batchError || batchSize <= 1) throw e;
            ++this.termEntriesBatchFailCount;
            if (this.termEntriesBatchFailCount >= BATCH_FAIL_THRESHOLD) {
                const newDefaultBatchSize = Math.ceil(this.termEntriesBatchSize / 2);
                console.warn(
                    `Yomitan termEntries failed due to batch size too many times, reducing batch size from ${this.termEntriesBatchSize} to ${newDefaultBatchSize}`
                );
                this.termEntriesBatchSize = newDefaultBatchSize;
                this.termEntriesBatchFailCount = 0;
            }
            return this.termEntriesBulk(tokens, triggerTokensWereModified, yomitanUrl, Math.ceil(batchSize / 2));
        }
    }
}
