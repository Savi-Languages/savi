export const TOKENIZE_BATCH_SIZE = 100; // 1k can cause 1.5GB memory on Yomitan for subtitles, Anki cards may be larger too
export const TERM_ENTRIES_BATCH_SIZE = 10; // 100 is only 10% faster (17s vs 19s for a 23min subtitle)
export const BATCH_FAIL_THRESHOLD = 3; // If we fail this many times due to batch size, reduce the batch size permanently.
export const TERM_ENTRIES_DEBOUNCE_MS = 10; // Prevents using too much resources
export const FREQUENCY_MODE_INFERENCE_GROUP_SIZE = 10;
export const FREQUENCY_MODE_INFERENCE_RANK_BASED_MATCHES = 7;

export const YEAR_MONTH_REGEX = /(?<year>20\d{2})(?<month>[01]\d)/;

export interface TokenPart {
    text: string;
    reading: string;
}

export interface TokenPartResult extends TokenPart {
    lemma?: string;
    lemmaReading?: string;
    headwords?: TermHeadword[][];
}

export interface TermHeadword {
    index: number;
    headwordIndex?: number;
    term: string;
    reading: string;
    sources: TermSource[];
    frequencies?: TermFrequency[];
    pronunciations?: TermPronunciation[];
}

interface TermSource {
    originalText: string;
    transformedText: string;
    deinflectedText: string;
    matchType: 'exact' | 'prefix' | 'suffix';
    matchSource: 'term' | 'reading' | 'sequence';
    isPrimary: boolean;
}

export type FrequencyMode = 'rank-based' | 'occurrence-based';
export interface TermFrequency {
    index: number;
    headwordIndex: number;
    dictionary: string;
    dictionaryIndex: number;
    dictionaryAlias: string;
    hasReading: boolean;
    frequencyMode?: FrequencyMode | null;
    frequency: number;
    displayValue: string | null;
    displayValueParsed: boolean;
}

/**
 * number: Mora position of the pitch accent downstep. A value of 0 indicates that the word does not have a downstep (heiban).
 * string: Pitch level of each mora with H representing high and L representing low. For example: HHLL for a 4 mora word. Add an additional pitch level at the end to explicitly define the suffix.
 *   - pattern: /^[HL]+$/
 */
export type PitchAccentPosition = number | string;
interface PitchAccent {
    type: 'pitch-accent';
    positions: PitchAccentPosition;
    nasalPositions: number[];
    devoicePositions: number[];
    tags: object[];
}

interface PhoneticTranscription {
    type: 'phonetic-transcription';
    ipa: string;
    tags: object[];
}

interface TermPronunciation {
    index: number;
    headwordIndex: number;
    dictionary: string;
    dictionaryIndex: number;
    dictionaryAlias: string;
    pronunciations: (PitchAccent | PhoneticTranscription)[];
}

export interface TokenizeResult {
    id: string;
    source: string;
    dictionary: string;
    index: number;
    content: TokenPartResult[][];
}

export interface TermEntriesResult {
    dictionaryEntries: TermDictionaryEntry[];
    originalTextLength: number;
    index: number;
}

export interface TermDictionaryEntry {
    headwords: TermHeadword[];
    frequencies: TermFrequency[];
    pronunciations: TermPronunciation[];
}
