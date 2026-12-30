/** One word's verdict from `POST /v2/gloss` — the server lemmatized it and
 *  decided. `skip` absent ⇒ render `gloss` above it. */
export interface GlossDecision {
    /** The surface we sent, echoed back (lowercased on our side). */
    readonly word: string;
    /** The dictionary form it resolved to — server-side truth, unavailable here. */
    readonly lemma?: string;
    readonly skip?: 'known' | 'function-word' | 'untokenized' | 'no-analyzer';
    readonly proficiency?: number;
    readonly gloss?: string;
}

/** Why a line's words were skipped, as counts BY REASON — never word by word.
 *
 *  The candidates are exactly the line's content words, so listing them would
 *  reconstruct what the user is watching. Hard constraint #2 tiers transcript
 *  text separately from aggregates and keeps snippets independently
 *  toggleable; a debug log that emits them by default sits on the wrong side
 *  of that line, however local the console feels.
 *
 *  Counts answer the only question the log exists to answer — "was this line
 *  suppressed, or is the pipeline broken?" — and carry no content. Exported so
 *  the property is TESTED rather than asserted in a comment (the first version
 *  of this logged every word while its commit message claimed it did not). */
export function skipSummary(decisions: readonly GlossDecision[]): string {
    const byReason = new Map<string, number>();
    for (const d of decisions) {
        if (d.skip) {
            byReason.set(d.skip, (byReason.get(d.skip) ?? 0) + 1);
        }
    }
    return [...byReason].map(([reason, count]) => `${reason}: ${count}`).join(', ');
}

/** Fold a `/v2/gloss` response into the surface → label map [`buildGlossHtml`]
 *  wants. Skipped words are absent (no label), as are rambling labels — an LLM
 *  fallback that returns a paragraph of senses must not be painted over a word. */
export function labelsFrom(decisions: readonly GlossDecision[]): Map<string, string> {
    const labels = new Map<string, string>();
    for (const d of decisions) {
        if (d.skip) {
            continue;
        }
        const gloss = d.gloss?.trim();
        if (gloss && isReasonableGloss(gloss)) {
            labels.set(d.word.toLowerCase(), gloss);
        }
    }
    return labels;
}

// A gloss LABEL must be short — a word or a short phrase. A long, sentence-like
// response is a misbehaving LLM fallback (rambling about senses/alternatives),
// not a usable label; the caller drops it rather than render a paragraph.
const MAX_GLOSS_CHARS = 60;
const MAX_GLOSS_WORDS = 8;

/** Whether `gloss` is short enough to be a usable label (vs. an LLM ramble). */
export function isReasonableGloss(gloss: string): boolean {
    const trimmed = gloss.trim();
    return (
        trimmed.length > 0 &&
        trimmed.length <= MAX_GLOSS_CHARS &&
        trimmed.split(/\s+/).filter(Boolean).length <= MAX_GLOSS_WORDS
    );
}
