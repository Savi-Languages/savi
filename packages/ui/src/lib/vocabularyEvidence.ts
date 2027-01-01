import { useEffect, useRef, type RefObject } from "react";
import { queue, drainSoon } from "./instances";
import type { SurfaceEncounter } from "./offlineQueue";
import { segmentReadingText, type ReadingToken } from "./readingStudy";
import { japaneseWord } from "./ankiKnowledgeSnapshot";
import type { ReadingDocument } from "./reading";
import { learnerKey, observe } from "./localEvidence";
import type { Channel } from "./wordKnowledge";

export function passageWords(text: string, tokens?: ReadingToken[]) {
  // Local books may have no server analysis. Emit isolated, unordered
  // tokens only. Never send the sentence, position, title or book ID.
  const words = new Set<string>();
  if (!tokens?.length && typeof Intl.Segmenter !== "function") return [];
  for (const t of tokens?.length ? tokens : segmentReadingText(text)) {
    if (t.reportable === false || (!t.reportable && !t.lemma)) continue;
    const word = japaneseWord(t.text);
    if (word && word.length <= 12 && /[\p{Script=Han}ァ-ヺ]/u.test(word))
      words.add(word);
  }
  return [...words].sort().slice(0, 24);
}

export function recordContact(
  owner: string | null,
  surfaces: string[],
  source: "reader:read" | "reader:listen" | "review:episode",
  id?: string,
  now = Date.now(),
) {
  if (!owner || owner !== queue.currentOwner() || !surfaces.length) return;
  const encounters: SurfaceEncounter[] = surfaces.map((surface) => ({
    id: id ?? crypto.randomUUID(),
    lang: "ja",
    surface,
    source,
    encounterContext: "line_incidental",
    occurredAtMs: now,
    createdAtMs: now,
  }));
  void queue
    .enqueue("vocabulary", { account: owner, encounters }, { owner, id })
    .then(drainSoon)
    .catch(() => {
      // Optional exposure tracking must never interrupt reading.
    });
}

export function episodeContact(
  owner: string | null,
  item: { lang: string; focus: string; learningKind?: string },
  rating: string,
  id: string,
  channel: Channel | null = item.learningKind === "listening"
    ? "listening"
    : "reading",
  at = Date.now(),
) {
  if (!/^ja(?:-|$)/i.test(item.lang)) return;
  if (!/^(episode_)?(again|hard|good|easy)$/.test(rating)) return;
  const focus = japaneseWord(item.focus);
  // A sentence grade is not a word grade. Only count the selected focus.
  if (owner && queue.currentOwner() === owner && focus && focus.length <= 12) {
    recordContact(owner, [focus], "review:episode", id, at);
    if (!channel) return;
    observe(
      learnerKey(),
      [focus],
      channel,
      rating.endsWith("again")
        ? "episodeMiss"
        : rating.endsWith("hard")
          ? "episodeHard"
          : "episodeHit",
      at,
      id,
    );
  }
}

export function usePassageContact(
  root: RefObject<HTMLDivElement | null>,
  doc: ReadingDocument,
  index: number,
  tokens: ReadingToken[] | undefined,
  listening: boolean,
  blocked: boolean,
) {
  const seen = useRef(new Set<string>());
  // A mounted document cannot change owners when its session expires.
  const owner = useRef(queue.currentOwner()).current;
  useEffect(() => {
    const target = root.current;
    const sentence = doc.sentences[index];
    if (!owner || blocked || !/^ja(?:-|$)/i.test(doc.lang)) return;
    if (!target || !sentence) return;
    const key = JSON.stringify([owner, doc.id, index, listening]);
    if (seen.current.has(key)) return;
    const element = target.querySelector('[data-sentence="' + index + '"]');
    if (!element) return;
    let timer: ReturnType<typeof setTimeout>;
    const dwell = () => {
      clearTimeout(timer);
      if (document.hidden || seen.current.has(key)) return;
      timer = setTimeout(
        () => {
          if (document.hidden || document.querySelector('[role="dialog"]'))
            return;
          const box = element.getBoundingClientRect();
          const view = target.getBoundingClientRect();
          const visible =
            Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top);
          if (visible <= 0 || visible < Math.min(box.height, view.height) * 0.5)
            return;
          if (queue.currentOwner() !== owner) return;
          const words = passageWords(sentence.text, tokens);
          seen.current.add(key);
          observe(
            learnerKey(),
            words,
            listening ? "listening" : "reading",
            "exposure",
          );
          recordContact(
            owner,
            words,
            listening ? "reader:listen" : "reader:read",
          );
        },
        listening ? 1000 : 2400,
      );
    };
    dwell();
    document.addEventListener("visibilitychange", dwell);
    target.addEventListener("scroll", dwell, { passive: true });
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", dwell);
      target.removeEventListener("scroll", dwell);
    };
  }, [root, doc, index, tokens, owner, listening, blocked]);
}
