import { Progress } from '@/lib';
import { fromBatches, HAS_LETTER_REGEX, NEWLINES_REGEX, STERM_AND_NEWLINES_REGEX } from '@/lib/util';
import { TermDictionary } from './client/TermDictionary';
import {
    type TokenPart,
    type TokenizeResult,
    BATCH_FAIL_THRESHOLD,
    type TokenPartResult,
    type TermHeadword,
    type PitchAccentPosition,
} from './client/types';
export { type TokenPart, type PitchAccentPosition } from './client/types';

export class Yomitan extends TermDictionary {
    async splitAndTokenizeBulk(
        text: string,
        statusUpdates?: (progress: Progress) => Promise<void>,
        yomitanUrl?: string
    ): Promise<TokenPart[][]> {
        return this.tokenizeBulk(
            text
                .split(STERM_AND_NEWLINES_REGEX)
                .map((p) => p.trim())
                .filter((p) => HAS_LETTER_REGEX.test(p)),
            statusUpdates,
            yomitanUrl
        );
    }

    async tokenize(text: string, yomitanUrl?: string): Promise<TokenPart[][]> {
        let tokens = this.tokenizeCache.get(text);
        if (tokens) return tokens;
        tokens = [];

        if (this.dt.dictionaryYomitanParser === 'mecab' && !this.getSupportsMecab()) {
            throw new Error('Yomitan is not configured to support MeCab');
        }
        const res: TokenizeResult[] = await this._executeAction(
            'tokenize',
            { text, scanLength: this.dt.dictionaryYomitanScanLength, parser: this.dt.dictionaryYomitanParser },
            yomitanUrl
        );
        if (!Array.isArray(res)) throw new Error(`Unexpected Yomitan tokenize response: ${JSON.stringify(res)}`);
        const tokenizeResults = this.filterDictionaries(res, this.dt.dictionaryYomitanParser);

        const newlines: { text: string; index: number }[] = [];
        for (const m of text.matchAll(NEWLINES_REGEX)) newlines.push({ text: m[0], index: m.index });

        for (const tokenizeResult of tokenizeResults) this.cacheFromTokenize(tokenizeResult, tokens, newlines); // Requires this.filterDictionaries to ensure one tokenizeResult per index
        this.tokenizeCache.set(text, tokens);
        return tokens;
    }

    async tokenizeBulk(
        allTexts: string[],
        statusUpdates?: (progress: Progress) => Promise<void>,
        yomitanUrl?: string,
        batchSize = this.tokenizeBatchSize
    ): Promise<TokenPart[][]> {
        let batchError = false;
        try {
            return await fromBatches(
                allTexts,
                async (texts) => {
                    const tokensByText: TokenPart[][][] = [];
                    const textsToFetch: string[] = [];
                    const fetchedTextIndices: number[] = [];
                    const newlinesByText: { text: string; index: number }[][] = [];
                    for (const [index, text] of texts.entries()) {
                        const tokensForText = this.tokenizeCache.get(text);
                        if (tokensForText) {
                            tokensByText[index] = tokensForText;
                            continue;
                        }
                        textsToFetch.push(text);
                        fetchedTextIndices.push(index);
                        const newlines: { text: string; index: number }[] = [];
                        for (const m of text.matchAll(NEWLINES_REGEX)) newlines.push({ text: m[0], index: m.index });
                        newlinesByText.push(newlines);
                    }
                    if (!textsToFetch.length) return tokensByText.flat();

                    if (this.dt.dictionaryYomitanParser === 'mecab' && !this.getSupportsMecab()) {
                        throw new Error('Yomitan is not configured to support MeCab');
                    }
                    const res: TokenizeResult[] | string = await this._executeAction(
                        'tokenize',
                        {
                            text: textsToFetch,
                            scanLength: this.dt.dictionaryYomitanScanLength,
                            parser: this.dt.dictionaryYomitanParser,
                        },
                        yomitanUrl
                    );
                    if (!Array.isArray(res)) {
                        if (typeof res === 'string' && res.includes('exceed')) batchError = true; // {"message":"Message exceeded maximum allowed size of 64MiB."}
                        throw new Error(`Unexpected Yomitan tokenize response: ${JSON.stringify(res)}`);
                    }
                    const tokenizeResults = this.filterDictionaries(res, this.dt.dictionaryYomitanParser);

                    // Requires this.filterDictionaries to ensure one tokenizeResult per index
                    for (const tokenizeResult of tokenizeResults) {
                        const tokensForText: TokenPart[][] = [];
                        this.cacheFromTokenize(tokenizeResult, tokensForText, newlinesByText[tokenizeResult.index]);
                        this.tokenizeCache.set(textsToFetch[tokenizeResult.index], tokensForText);
                        tokensByText[fetchedTextIndices[tokenizeResult.index]] = tokensForText;
                    }

                    if (this.dt.dictionaryYomitanParser !== 'scanning-parser' && this.supportsTermEntriesBulk) {
                        const termsToFetch = new Set<string>();
                        for (const tokenizeResult of tokenizeResults) {
                            for (const tokenParts of tokenizeResult.content) {
                                const tokenPart = tokenParts[0];
                                if (!tokenPart) continue;
                                const token = tokenParts
                                    .map((p) => p.text)
                                    .join('')
                                    .trim();
                                termsToFetch.add(token);
                            }
                        }
                        await this.termEntriesBulk(Array.from(termsToFetch), false, yomitanUrl);
                    }

                    return tokensByText.flat();
                },
                { batchSize, statusUpdates }
            );
        } catch (e) {
            if (!batchError || batchSize <= 1) throw e;
            ++this.tokenizeBatchFailCount;
            if (this.tokenizeBatchFailCount >= BATCH_FAIL_THRESHOLD) {
                const newDefaultBatchSize = Math.ceil(this.tokenizeBatchSize / 2);
                console.warn(
                    `Yomitan tokenize failed due to batch size too many times, reducing batch size from ${this.tokenizeBatchSize} to ${newDefaultBatchSize}`
                );
                this.tokenizeBatchSize = newDefaultBatchSize;
                this.tokenizeBatchFailCount = 0;
            }
            return this.tokenizeBulk(allTexts, statusUpdates, yomitanUrl, Math.ceil(batchSize / 2));
        }
    }

    private cacheFromTokenize(
        tokenizeResult: TokenizeResult,
        tokensForText: TokenPart[][],
        newlines: { text: string; index: number }[]
    ): void {
        let currIndex = 0;
        for (const tokenParts of tokenizeResult.content) {
            const tokenPart = tokenParts[0];
            if (!tokenPart) continue;

            const tokenText = tokenParts.map((p) => p.text).join('');
            currIndex += tokenText.length;
            while (newlines.length && newlines[0].index < currIndex) {
                const { text } = newlines.shift()!;
                if (tokenText.includes(text)) continue; // scanning-parser includes newlines
                tokensForText.push([{ text, reading: '' }]);
                currIndex += text.length;
            }
            tokensForText.push(tokenParts.map((p) => ({ text: p.text, reading: p.reading })));
            const token = tokenText.trim();

            if (!this.lemmatizeCache.has(token)) this.extractLemmaFromMecab(token, tokenPart);

            const headwords = tokenPart.headwords;
            if (headwords) {
                if (!this.lemmatizeCache.has(token)) this.extractLemmas(token, headwords);
                if (!this.frequencyCache.has(token)) this.extractFrequencyFromTokenize(token, headwords);
                if (!this.pitchAccentCache.has(token)) this.extractPitchAccentFromTokenize(token, headwords);
            }
        }
        while (newlines.length) {
            const { text } = newlines.shift()!;
            tokensForText.push([{ text, reading: '' }]);
        }
    }

    verifyTokenizeResult(originalText: string, tokenizeRes: TokenPart[][]): void {
        const originalTextFromTokenize = tokenizeRes.map((t) => t.map((p) => p.text).join('')).join('');
        if (originalTextFromTokenize === originalText) return;
        throw new Error(
            `Tokenize result does not match the original text:\n${originalText}\n--->\n${originalTextFromTokenize}`
        );
    }

    private extractLemmaFromMecab(token: string, tokenPart: TokenPartResult): void {
        if (!this.getSupportsMecabLemma()) return;
        const lemmas: string[] = [];
        if (tokenPart.lemma?.length) lemmas.push(tokenPart.lemma);
        if (tokenPart.lemmaReading?.length && !lemmas.includes(tokenPart.lemmaReading)) {
            lemmas.push(tokenPart.lemmaReading);
        }
        if (lemmas.length) this.lemmatizeCache.set(token, lemmas);
    }

    /**
     * Extract the minimum frequency for a token in a rank-based frequency dictionary using Yomitan's tokenize API.
     */
    private extractFrequencyFromTokenize(
        token: string,
        tokenizeHeadwords: TermHeadword[][],
        preferTermSource = true
    ): void {
        if (!this.supportsTokenizeFrequency) return;
        let minFrequency: number | null = null;
        for (const headwords of tokenizeHeadwords) {
            for (const headword of headwords) {
                for (const source of headword.sources) {
                    if (source.originalText !== token) continue;
                    if (!source.isPrimary) continue;
                    if (source.matchType !== 'exact') continue;
                    if (source.matchSource !== 'term' && preferTermSource) continue; // Frequency of this exact form, don't promote rare kanji
                    if (!headword.frequencies) continue;
                    for (const f of headword.frequencies) {
                        if (!Number.isFinite(f.frequency) || f.frequency <= 0) continue;
                        if (this.resolveFrequencyMode(token, f) !== 'rank-based') continue;
                        minFrequency = minFrequency === null ? f.frequency : Math.min(minFrequency, f.frequency);
                    }
                    break;
                }
            }
        }
        if (minFrequency === null && preferTermSource) {
            return this.extractFrequencyFromTokenize(token, tokenizeHeadwords, false);
        }
        this.frequencyCache.set(token, minFrequency);
    }

    /**
     * Extract the first pitch accent position for a token using Yomitan's tokenize API.
     */
    private extractPitchAccentFromTokenize(token: string, tokenizeHeadwords: TermHeadword[][]): void {
        if (!this.supportsTokenizePronunciations) return;
        const pitchAccents = new Map<PitchAccentPosition, number>();
        for (const headwords of tokenizeHeadwords) {
            for (const headword of headwords) {
                for (const source of headword.sources) {
                    if (source.originalText !== token) continue;
                    if (!source.isPrimary) continue;
                    if (source.matchType !== 'exact') continue;
                    if (!headword.pronunciations) continue;
                    for (const termPronunciations of headword.pronunciations) {
                        for (const p of termPronunciations.pronunciations) {
                            if (p.type !== 'pitch-accent') continue;
                            pitchAccents.set(p.positions, (pitchAccents.get(p.positions) ?? 0) + 1);
                        }
                    }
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
    }
}
