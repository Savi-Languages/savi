import type { GlossedWordEntry } from '../../messages';
import type { GlossSegment } from './segments';

const escapeHtml = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Rebuild the line as HTML, wrapping each glossed word in a ruby whose `<rt>`
 *  carries its translation; everything else is escaped plain text. Returns `''`
 *  when nothing got a gloss (the caller then leaves the line as plain text).
 *  `glossFor(lemma)` returns the translation, or undefined if not (yet) resolved. */
export function buildGlossHtml(segments: GlossSegment[], glossFor: (lemma: string) => string | undefined): string {
    let html = '';
    let glossed = false;
    for (const seg of segments) {
        if (seg.word && seg.content && seg.lemma) {
            const gloss = glossFor(seg.lemma);
            if (gloss && gloss.trim().length > 0) {
                html += `<ruby class="asb-gloss">${escapeHtml(seg.text)}<rt>${escapeHtml(gloss)}</rt></ruby>`;
                glossed = true;
                continue;
            }
        }
        html += escapeHtml(seg.text);
    }
    return glossed ? html : '';
}

/** Undo `escapeHtml` on extracted `<rt>` label text (labels may legitimately
 *  contain &, <, etc. after DeepL — they were escaped at render time). */
const unescapeHtml = (s: string): string =>
    s
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');

/** The words a settled gloss-HTML line actually wraps in gloss ruby, each with
 *  the LABEL it displays (SV-20: the daemon persists the label so the reviewer
 *  can key sense pairs off it) — the exact render truth. Safe to extract with a
 *  pattern because WE generated the markup and word segments are pure letter
 *  runs (no entities possible inside them). De-duplicated by word. */
export function glossedEntriesFromHtml(html: string): GlossedWordEntry[] {
    const out: GlossedWordEntry[] = [];
    const seen = new Set<string>();
    for (const match of html.matchAll(/<ruby class="asb-gloss">([^<]+)<rt>([^<]*)<\/rt>/g)) {
        const word = match[1].toLowerCase();
        if (!seen.has(word)) {
            seen.add(word);
            out.push({ word, gloss: unescapeHtml(match[2]).trim() });
        }
    }
    return out;
}

/** The lowercased glossed words only (legacy shape — see
 *  [`glossedEntriesFromHtml`] for the labeled SV-20 form). */
export function glossedLemmasFromHtml(html: string): string[] {
    return glossedEntriesFromHtml(html).map((e) => e.word);
}
