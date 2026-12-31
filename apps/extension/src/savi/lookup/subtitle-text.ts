// Base word offsets are UTF-16 offsets throughout the tokenizer and DOM Range APIs.
// A pronunciation, translation label or fallback parenthesis is not part of that word.
const annotation = 'rt, rp, rtc';

// A rendered line break occupies one position in the tokenizer's input,
// but it has no word or glyph to highlight.
export const baseNodeText = (node: Node) => (node.nodeType === 1 ? '\n' : (node.textContent ?? ''));

export const inAnnotation = (node: Node | null): boolean =>
    (node?.nodeType === 1 ? (node as Element) : node?.parentElement)?.closest(annotation) != null;

export const baseTextWalker = (root: HTMLElement) =>
    document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
        root.childElementCount === 0
            ? null
            : {
                  acceptNode: (node) => {
                      if (node.nodeType === 1 && node.nodeName !== 'BR') return NodeFilter.FILTER_SKIP;
                      return inAnnotation(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
                  },
              }
    );

export function baseTextOf(root: HTMLElement): string {
    if (!root.childElementCount || !root.querySelector(annotation + ', br')) return root.textContent ?? '';
    const walker = baseTextWalker(root);
    let text = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) text += baseNodeText(node);
    return text;
}

/** For display and lookup only. Store and revalidate the original timed source. */
export function cueBaseText(source: string): string {
    if (!/[<&]/.test(source)) return source;
    // Provider markup stays in an inert template, never in the live page.
    const template = document.createElement('template');
    template.innerHTML = source;
    template.content.querySelectorAll(annotation + ', script, style').forEach((node) => node.remove());
    template.content.querySelectorAll('br').forEach((node) => node.replaceWith('\n'));
    return template.content.textContent ?? '';
}

/** A single DOM range crossing a reading includes its glyph boxes. Measure
 * the intersected base text nodes separately and union the resulting rows. */
export function baseRangesForSpan(root: HTMLElement, start: number, end: number): Range[] {
    if (start < 0 || start >= end) return [];
    const walker = baseTextWalker(root);
    const ranges: Range[] = [];
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const next = offset + baseNodeText(node).length;
        if (node.nodeType === 3 && next > start && next > offset) {
            const range = document.createRange();
            range.setStart(node, Math.max(0, start - offset));
            range.setEnd(node, Math.min(end, next) - offset);
            ranges.push(range);
        }
        if (next >= end) return ranges;
        offset = next;
    }
    return [];
}

/** Outer endpoints for callers needing one anchor rather than per-glyph hit areas. */
export function baseRangeForSpan(root: HTMLElement, start: number, end: number): Range | null {
    const ranges = baseRangesForSpan(root, start, end);
    const first = ranges[0];
    const last = ranges.at(-1);
    if (!first || !last) return null;
    if (first !== last) first.setEnd(last.endContainer, last.endOffset);
    return first;
}
