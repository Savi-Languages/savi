import KanjiCard from "../KanjiCard";
import { createElement, type ReactNode } from "react";

export const styles: Record<string, string> = {
  reading: "text-lg text-study",
  pitch: "text-sm text-text",
  section: "space-y-3",
  "section-title": "hidden",
  "kanji-block": "rounded-lg bg-surface-2 p-3 space-y-2 mb-3",
  "kanji-char": "text-2xl font-semibold mr-3",
  "kanji-meaning": "font-medium",
  "kanji-reading-row": "flex gap-2",
  "kanji-reading-chips": "flex flex-wrap gap-2",
  "kanji-story": "text-sm leading-relaxed",
  "kanji-story-src": "font-semibold mr-2",
  "kanji-comp": "text-sm text-text",
  "kanji-examples": "text-sm text-text",
  example: "rounded-lg bg-surface-2 p-3 space-y-1",
  "example-jp": "text-lg",
  "example-reading": "text-sm text-text",
  "example-en": "text-sm",
  related: "mb-2",
  "related-word": "text-study",
  furigana: "text-xl leading-loose",
  "furigana-target": "text-study",
  "ctx-label": "block font-medium mb-1",
  "ctx-block": "mt-3",
  "ctx-translation": "italic text-muted",
  metaphor: "text-muted",
  pos: "block text-sm text-muted",
  gloss: "block",
};
/**
 * Render only inert semantic markup. Anki HTML never runs scripts, styles, URLs
 * or handlers.
 */
export function safeCardNode(
  node: Node,
  media: Record<string, string>,
  key: number,
): ReactNode {
  if (node.nodeType === 3)
    return node.textContent?.replace(/\[sound:[^\]]*\]/g, "");
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (
    [
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "button",
      "svg",
      "link",
      "meta",
    ].includes(tag)
  )
    return null;
  if (el.classList.contains("kanji-block")) {
    const glyph = el.querySelector(".kanji-char")?.textContent?.trim();
    if (glyph && /^\p{Script=Han}$/u.test(glyph)) {
      const field = (name: string) =>
        el.querySelector(name)?.textContent?.trim();
      const readings = (label: string) =>
        Array.from(el.querySelectorAll(".kanji-reading-row"))
          .filter(
            (row) =>
              row.querySelector(".kanji-reading-label")?.textContent?.trim() ===
              label,
          )
          .flatMap((row) =>
            Array.from(
              row.querySelectorAll(".kanji-reading-chip"),
              (node) => node.textContent?.trim() || "",
            ).filter(Boolean),
          );
      const story = Array.from(el.querySelectorAll(".kanji-story")).find(
        (node) =>
          node.querySelector(".kanji-story-src")?.textContent?.trim() === "RTK",
      );
      return (
        <KanjiCard
          key={key}
          kanji={glyph}
          keyword={field(".kanji-meaning")}
          on={readings("音")}
          kun={readings("訓")}
          components={field(".kanji-comp")
            ?.replace(/^構成[:：]\s*/, "")
            .split(/[,;]\s*/)}
          examples={field(".kanji-examples")?.replace(/^例[：:\s]+/, "")}
          communityStory={story?.textContent?.trim().replace(/^RTK\s*/, "")}
        />
      );
    }
  }
  // Legacy Anki cards may contain both personal and community mnemonics.
  // Only render explicitly sourced RTK stories; do not guess unlabelled ones.
  if (
    el.classList.contains("kanji-story") &&
    el.querySelector(".kanji-story-src")?.textContent?.trim() !== "RTK"
  )
    return null;
  if (tag === "img") {
    const src = media[el.getAttribute("src") ?? ""];
    return src &&
      /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(src) ? (
      <img
        key={key}
        src={src}
        alt="Captured scene from your Anki card"
        className="max-h-72 max-w-full rounded-xl object-contain"
      />
    ) : null;
  }
  const children = Array.from(el.childNodes).map((child, i) =>
    safeCardNode(child, media, i),
  );
  if (
    ![
      "div",
      "span",
      "p",
      "b",
      "strong",
      "em",
      "i",
      "ruby",
      "rt",
      "rp",
      "br",
      "hr",
      "ul",
      "ol",
      "li",
    ].includes(tag)
  )
    return children;
  return createElement(
    tag,
    {
      key,
      className:
        Array.from(el.classList)
          .map((c) => styles[c] ?? "")
          .join(" ") || undefined,
    },
    ...children,
  );
}
