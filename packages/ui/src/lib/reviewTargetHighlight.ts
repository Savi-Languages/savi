/** Presentation only: a reading suffix is not part of a saved review identity. */
export function reviewHighlightTarget(target: string): string {
  return target.replace(/[（(][\p{Script=Hiragana}\p{Script=Katakana}ー・\s]+[）)]\s*$/u, "").trim();
}
export function highlightedTokens(tokens: readonly { text: string; lemma?: string | null }[], target: string): Set<number> {
  const term = reviewHighlightTarget(target);
  const selected = new Set<number>();
  if (!term) return selected;
  tokens.forEach((token, start) => {
    if (token.lemma === term || token.text === term) selected.add(start);
    let text = "";
    for (let end = start; end < tokens.length; end++) {
      text += tokens[end].text;
      if (!term.startsWith(text)) break;
      if (text === term) { for (let i = start; i <= end; i++) selected.add(i); break; }
    }
  });
  return selected;
}
/** Add missing highlights to parsed, inert card markup without changing cache keys
 * or touching ruby readings. Existing server highlights handle inflected words. */
export function highlightCardSentence(sections: Element[] | undefined, target: string): void {
  const term = reviewHighlightTarget(target);
  if (!term) return;
  for (const section of sections ?? []) for (const line of section.querySelectorAll(".furigana")) {
    if (line.querySelector(".furigana-target")) continue;
    const nodes: { node: Text; start: number; end: number }[] = [];
    let text = "";
    const visit = (node: Node) => {
      if (node.nodeType === 1 && ["RT", "RP"].includes((node as Element).tagName)) return;
      if (node.nodeType === 3) {
        const start = text.length; text += node.textContent ?? "";
        nodes.push({ node: node as Text, start, end: text.length });
      } else node.childNodes.forEach(visit);
    };
    visit(line);
    const rubyBounds = new Map<Element, { start: number; end: number }>();
    for (const { node, start, end } of nodes) {
      const ruby = node.parentElement?.closest("ruby");
      if (!ruby) continue;
      const bounds = rubyBounds.get(ruby);
      rubyBounds.set(ruby, { start: Math.min(bounds?.start ?? start, start), end: Math.max(bounds?.end ?? end, end) });
    }
    const ranges: { start: number; end: number }[] = [];
    for (let start = text.indexOf(term); start >= 0; start = text.indexOf(term, start + term.length)) {
      const end = start + term.length;
      // A ruby is highlighted as a whole: never color a larger word merely
      // because its base text contains the target as a substring.
      const splitsRuby = [...rubyBounds.values()].some(bounds =>
        (start > bounds.start && start < bounds.end) || (end > bounds.start && end < bounds.end));
      if (!splitsRuby) ranges.push({ start, end });
    }
    for (const { node, start, end } of nodes) {
      const overlaps = ranges.filter(range => range.start < end && range.end > start);
      if (!overlaps.length) continue;
      const ruby = node.parentElement?.closest("ruby");
      if (ruby) { ruby.classList.add("furigana-target"); continue; }
      // Work backwards so multiple occurrences do not invalidate text offsets.
      for (const range of overlaps.reverse()) {
        const from = Math.max(start, range.start) - start, to = Math.min(end, range.end) - start;
        const match = node.splitText(from); match.splitText(to - from);
        const span = node.ownerDocument.createElement("span"); span.className = "furigana-target";
        match.replaceWith(span); span.append(match);
      }
    }
  }
}
