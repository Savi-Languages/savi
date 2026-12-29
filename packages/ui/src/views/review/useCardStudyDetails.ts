import { useEffect, useMemo, useState } from "react";
import type { ResolvedLine } from "../../lib/encounterLine";
import {
  loadReviewCard,
  splitCardSections,
  type CardDisplay,
} from "../../lib/reviewCard";
import type { currentCard } from "../../lib/reviewSession";

export function useCardStudyDetails(
  card: ReturnType<typeof currentCard>,
  flipped: boolean,
  lang: string,
  lineData: ResolvedLine | null,
  display: CardDisplay,
) {
  const [detail, setDetail] = useState({
    term: "",
    reading: "",
    definition: "",
    hint: "",
  });
  const item = useMemo(() => {
    if (!card || !flipped || lang !== "ja") return null;
    const line = lineData;
    return {
      id: "mixed:" + card.lemma,
      lang,
      focus: card.lemma,
      meaning: card.senses[0]?.gloss ?? "",
      episodeId: line?.episode.id ?? "",
      episodeTitle: line?.episode.title ?? "",
      show: line?.episode.show ?? "",
      lineText: line?.text ?? "",
      lineStartMs: line?.startMs ?? 0,
      lineEndMs: line?.endMs ?? 0,
      context: line?.context,
      kind: "refresh" as const,
      reason: "",
      createdAtMs: 0,
      dueAtMs: 0,
      dismissed: false,
    };
  }, [card, flipped, lang, lineData]);
  useEffect(() => {
    let active = true;
    if (item && (display.reading || display.meaning || display.kanji))
      void loadReviewCard(item)
        .then(({ html }) => {
          if (!active) return;
          const sections = splitCardSections(html);
          const gloss = sections.meaning?.[0]?.querySelector(".sense .gloss");
          const block = sections.kanji?.[0]?.querySelector(".kanji-block");
          const story = block?.querySelector(".kanji-story");
          const approved = story?.querySelector(".kanji-story-src");
          const single = block?.querySelector(".kanji-char")?.textContent;
          const tip =
            approved?.textContent === "RTK" && single === item.focus
              ? story?.textContent?.replace(/^RTK\s*/, "").trim()
              : "";
          setDetail({
            term: item.focus,
            reading: sections.reading?.[0]?.textContent?.trim() ?? "",
            definition: gloss?.textContent?.trim() ?? "",
            hint: tip ?? "",
          });
        })
        .catch(() => {
          // Keep the original review text if enrichment fails.
        });
    return () => {
      active = false;
    };
  }, [item, display.reading, display.meaning, display.kanji]);
  return { item, detail };
}
