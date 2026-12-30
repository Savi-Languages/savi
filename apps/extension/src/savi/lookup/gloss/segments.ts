import { FRENCH_STOPWORDS } from './french-stopwords';
import { GERMAN_STOPWORDS } from './german-stopwords';
import { SPANISH_AUXILIARY_FORMS, SPANISH_STOPWORDS } from './spanish-stopwords';

// Languages whose words are NOT whitespace/letter separable — they need a
// morphological analyzer (the daemon), so client-side glossing skips them. Keyed
// by BCP-47 primary subtag. (Japanese is covered by the hover dictionary.)
const NON_SPACE_DELIMITED = new Set(['ja', 'zh', 'yue', 'wuu', 'ko', 'th', 'lo', 'km', 'my', 'bo']);

/** One piece of a subtitle line: a word token or the gap between words. The
 *  pieces concatenate back to the original line exactly. */
export interface GlossSegment {
    /** The exact substring of the line. */
    readonly text: string;
    /** True for a word (a run of Unicode letters), false for gaps/punctuation. */
    readonly word: boolean;
    /** Lowercased surface — the lemma key today (the `es` analyzer lowercases). */
    readonly lemma?: string;
    /** A glossable content word: not a stopword, ≥ 2 letters, not a proper noun. */
    readonly content?: boolean;
    /** A likely proper noun (capitalized, not at a sentence start) — never glossed. */
    readonly properNoun?: boolean;
}

/** Whether `lang` is glossed client-side (space-delimited; not a CJK/Thai-style
 *  script that needs a morphological analyzer). Keyed by BCP-47 primary subtag. */
export function isGlossableLanguage(lang: string): boolean {
    const primary = (lang ?? '').split('-')[0].toLowerCase();
    return primary.length > 0 && !NON_SPACE_DELIMITED.has(primary);
}

const EMPTY_STOPWORDS: ReadonlySet<string> = new Set<string>();

/** The structural-word stoplist for a target language, keyed by BCP-47 primary
 *  subtag. An unmirrored language gets an EMPTY set on purpose: this is a
 *  payload prefilter and the server owns the real decision, so the safe failure
 *  is sending too much, never too little (see [`glossCandidates`]). */
function stopwordsFor(lang: string): ReadonlySet<string> {
    switch ((lang ?? '').split('-')[0].toLowerCase()) {
        case 'es':
            return SPANISH_STOPWORDS;
        case 'fr':
            return FRENCH_STOPWORDS;
        case 'de':
            return GERMAN_STOPWORDS;
        default:
            return EMPTY_STOPWORDS;
    }
}

/** A content word iff it is not a function word IN THE TARGET LANGUAGE and at
 *  least two letters — mirrors the analyzer's noise policy, as a prefilter.
 *
 *  `lang` is load-bearing: before 0.47.0 the Spanish sets were applied to every
 *  space-delimited language. Measured against the vendored French and German
 *  frequency lists, that wrongly dropped 25 French and 38 German surfaces —
 *  mostly Spanish words that appear in those corpora anyway, but including real
 *  vocabulary: German `los` ("was ist los?") and `tu` (imperative of `tun`),
 *  French `sons` (plural of `son`, a sound). Each would have gone unglossed
 *  forever, because the client never asks the server about a word it has
 *  already filtered out.
 *
 *  The overlap between the three languages' function words is large, so the
 *  damage was narrower than it looks — the severe half of this bug was the
 *  capitalization heuristic in [`segmentLine`], not this list.
 *
 *  Spanish additionally carries [`SPANISH_AUXILIARY_FORMS`], which catches
 *  conjugations like `seré` whose LEMMA is a function word. French and German
 *  get no equivalent and need none: since SV-40 the server returns
 *  `skip: 'function-word'` for exactly those, so the list is a legacy
 *  optimization rather than the thing keeping glossing correct. */
export function isContentWord(lemma: string, lang: string): boolean {
    if (lemma.length < 2) {
        return false;
    }
    if (stopwordsFor(lang).has(lemma)) {
        return false;
    }
    const primary = (lang ?? '').split('-')[0].toLowerCase();
    return primary !== 'es' || !SPANISH_AUXILIARY_FORMS.has(lemma);
}

// After one of these, the next capitalized word starts a new sentence (so it is
// an ordinary word, not a proper noun). Includes Spanish inverted marks.
const SENTENCE_BOUNDARY = /[.!?…:;¿¡\n]/;

/** True if `surface` begins with an uppercase letter (accent-aware). */
export function startsUppercase(surface: string): boolean {
    return /^\p{Lu}/u.test(surface);
}

// Languages that capitalize EVERY noun, not just proper ones — so "a
// mid-sentence capital is a name" does not hold and the heuristic below must be
// switched off. German is the only one savi supports; Luxembourgish (lb) shares
// the rule if it is ever added.
const CAPITALIZES_ALL_NOUNS = new Set(['de', 'lb']);

/** Split a line into word/gap segments (offset-preserving; concatenation
 *  reproduces the line). Words are runs of Unicode letters — covers á é í ó ú ü ñ
 *  ä ö ü ß and any Latin-script language — matching the analyzer's tokenization.
 *
 *  A capitalized word that is NOT at a sentence start is flagged a proper noun,
 *  so names like "Elena" or "Madrid" aren't glossed while sentence-initial
 *  capitals stay ordinary. That heuristic assumes only proper nouns are
 *  capitalized mid-sentence, which is true for Romance languages and **false for
 *  German**, where every noun is: applying it there would refuse to gloss
 *  `Haus`, `Buch`, `Kind` — most of the content words a learner needs — so
 *  `lang` disables it for [`CAPITALIZES_ALL_NOUNS`]. The cost is that German
 *  names reach the server too, which is the right direction: the server decides,
 *  and over-sending costs payload while under-sending un-glosses a word forever. */
export function segmentLine(text: string, lang: string = ''): GlossSegment[] {
    const segments: GlossSegment[] = [];
    const re = /\p{L}+/gu;
    const primary = (lang ?? '').split('-')[0].toLowerCase();
    const namesAreCapitalized = !CAPITALIZES_ALL_NOUNS.has(primary);
    let last = 0;
    let atSentenceStart = true; // the first word of the line is sentence-initial
    for (const match of text.matchAll(re)) {
        const index = match.index ?? 0;
        if (index > last) {
            const gap = text.slice(last, index);
            segments.push({ text: gap, word: false });
            if (SENTENCE_BOUNDARY.test(gap)) {
                atSentenceStart = true;
            }
        }
        const surface = match[0];
        const lemma = surface.toLowerCase();
        const properNoun = namesAreCapitalized && !atSentenceStart && startsUppercase(surface);
        const content = isContentWord(lemma, lang) && !properNoun;
        segments.push({ text: surface, word: true, lemma, content, properNoun });
        atSentenceStart = false;
        last = index + surface.length;
    }
    if (last < text.length) {
        segments.push({ text: text.slice(last), word: false });
    }
    return segments;
}

/** The surfaces of a line worth asking the server about: content words, in
 *  order, de-duplicated, lowercased.
 *
 *  This is a cheap PRE-filter, not the decision — the server makes that, and it
 *  is the only side that can, since it owns the lemmatizer. All this avoids is
 *  shipping punctuation, one-letter tokens, obvious structural words and
 *  proper nouns across the wire. Being too generous here costs a little
 *  payload; being too STRICT silently un-glosses a word forever, so when in
 *  doubt, send it. */
export function glossCandidates(segments: GlossSegment[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const seg of segments) {
        if (seg.word && seg.content && seg.lemma && !seen.has(seg.lemma)) {
            seen.add(seg.lemma);
            out.push(seg.lemma);
        }
    }
    return out;
}

/** The distinct lemmas of a line that are candidates to gloss: content words
 *  whose lemma is not in `known`. Order-preserving, de-duplicated.
 *
 *  @deprecated SV-40 — the known-set filter moved to the server, because THIS
 *  is where the bug lived: `known` is keyed by real lemmas but `seg.lemma` is a
 *  lowercased surface, so `sabía` never matched a known `saber` and stayed
 *  labelled forever. Use [`glossCandidates`] + `POST /v2/gloss`. */
export function glossableLemmas(segments: GlossSegment[], known: ReadonlySet<string>): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const seg of segments) {
        if (seg.word && seg.content && seg.lemma && !known.has(seg.lemma) && !seen.has(seg.lemma)) {
            seen.add(seg.lemma);
            out.push(seg.lemma);
        }
    }
    return out;
}
