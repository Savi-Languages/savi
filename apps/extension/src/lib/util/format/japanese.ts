import { PitchAccentPosition } from '../../yomitan/yomitan';

export const HAS_LETTER_REGEX = /\p{L}/u;

export const NEWLINES_REGEX = /\r?\n/g;

export const STERM_AND_NEWLINES_REGEX = /(?:\p{STerm}|\r?\n)+/u;

export const ONLY_ASCII_LETTERS_REGEX = /^[a-z]+$/i;

const KANA_ONLY_REGEX =
    /^[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF61-\uFF9F\u{1B000}-\u{1B0FF}\u{1B100}-\u{1B12F}\u{1B130}-\u{1B16F}\u{1AFF0}-\u{1AFFF}]+$/u;
export function isKanaOnly(text: string) {
    return KANA_ONLY_REGEX.test(text.normalize('NFC'));
}

const KATAKANA_ONLY_REGEX =
    /^[\u30A0-\u30FF\u31F0-\u31FF\u3099\u309A\uFF61-\uFF9F\u{1B000}-\u{1B0FF}\u{1B100}-\u{1B12F}\u{1B130}-\u{1B16F}\u{1AFF0}-\u{1AFFF}]+$/u;
export function isKatakanaOnly(text: string) {
    return KATAKANA_ONLY_REGEX.test(text.normalize('NFC'));
}

const SMALL_KANAS = [
    'ぁ',
    'ぃ',
    'ぅ',
    'ぇ',
    'ぉ',
    'ゃ',
    'ゅ',
    'ょ',
    'ゎ',
    'ァ',
    'ィ',
    'ゥ',
    'ェ',
    'ォ',
    'ャ',
    'ュ',
    'ョ',
    'ヮ',
];

export function getKanaMoras(kana: string): string[] {
    const moras: string[] = [];
    for (const char of kana.normalize('NFC')) {
        if (SMALL_KANAS.includes(char) && moras.length > 0) moras[moras.length - 1] += char;
        else moras.push(char);
    }
    return moras;
}

export function isKanaMoraPitchHigh(index: number, positions: PitchAccentPosition): boolean {
    if (typeof positions === 'string') return positions[index] === 'H';
    if (positions === 0) return index > 0;
    if (positions === 1) return index < 1;
    return index > 0 && index < positions;
}

export function isAttachedParticlePitchHigh(
    candidateText: string | undefined,
    prevPitch: PitchAccentContext
): boolean | null {
    if (candidateText?.length !== 1 || !isKanaOnly(candidateText)) return null;
    const { prevMoras, prevPitchAccent } = prevPitch;
    if (!prevMoras?.length || prevPitchAccent === undefined) return null;
    if (typeof prevPitchAccent === 'number') return isKanaMoraPitchHigh(prevMoras.length, prevPitchAccent); // Position as a number is handled naturally even with out-of-range mora counts
    if (prevPitchAccent.length > prevMoras.length) return isKanaMoraPitchHigh(prevMoras.length, prevPitchAccent); // Position explicitly includes pitch for attaching particles
    if (prevPitchAccent.length) return isKanaMoraPitchHigh(prevMoras.length - 1, prevPitchAccent); // Default to the same pitch as the last mora
    return null;
}

export interface PitchAccentContext {
    prevMoras?: string[];
    prevPitchAccent?: PitchAccentPosition;
    prevPitchHigh?: boolean;
}
export function clearPitchAccentContext(pitchCtx: PitchAccentContext) {
    pitchCtx.prevMoras = undefined;
    pitchCtx.prevPitchAccent = undefined;
    pitchCtx.prevPitchHigh = undefined;
}

export function normalizeForSearch(text: string): string {
    return text
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .replace(/ß/g, 'ss')
        .replace(/ẞ/g, 'SS')
        .replace(/æ/g, 'ae')
        .replace(/Æ/g, 'AE')
        .replace(/œ/g, 'oe')
        .replace(/Œ/g, 'OE')
        .replace(/ø/g, 'o')
        .replace(/Ø/g, 'O')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .replace(/ł/g, 'l')
        .replace(/Ł/g, 'L')
        .normalize('NFC');
}

export function normalizeSearchText(text: string): string {
    return text.normalize('NFKC').trim().toLocaleLowerCase();
}

export function normalizedLookupTerms(...texts: Array<string | null | undefined>): string[] {
    return Array.from(
        new Set(
            texts
                .flatMap((text) => {
                    if (!text) return [];
                    const normalized = normalizeForSearch(text);
                    if (!normalized.length || normalized === text) return [text];
                    return [text, normalized];
                })
                .filter((text) => Boolean(text))
                .map(normalizeSearchText)
                .filter((text) => text.length)
        )
    );
}
