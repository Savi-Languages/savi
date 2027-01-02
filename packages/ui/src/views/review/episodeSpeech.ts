import { loadReviewCard, splitCardSections } from "../../lib/reviewCard";
import { matchesLanguage } from "../../lib/languageTag";
import type { WatchReviewItem } from "../../lib/watchReview";

// A device voice can choose the wrong reading for a homograph. Only use
// furigana belonging to the exact sentence, never a related example.
export function spokenLine(line: string, sections?: Element[]) {
  for (const section of sections ?? []) {
    const body = section.querySelector(".furigana");
    if (!body || !body.querySelector("ruby rt")) continue;
    const source = body.cloneNode(true) as Element;
    source.querySelectorAll("rt, rp").forEach((el) => el.remove());
    if (source.textContent !== line) continue;
    const spoken = body.cloneNode(true) as Element;
    for (const ruby of spoken.querySelectorAll("ruby")) {
      const reading = ruby.querySelector("rt")?.textContent?.trim();
      if (
        !reading ||
        !/^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(reading)
      )
        return;
      ruby.replaceWith(reading);
    }
    return spoken.textContent || undefined;
  }
}

// Reuse the same account-scoped dictionary request as the visible card.
// Reveal autoplay may need the reading before the details have rendered.
export async function episodeSpeech(item: WatchReviewItem) {
  const line = item.lineText.trim() || item.focus.trim();
  if (
    !item.focus ||
    !matchesLanguage(item.lang, "ja") ||
    !/\p{Script=Han}/u.test(line)
  )
    return line;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    // A slow dictionary must not block local playback. Let the shared
    // request finish for the visible card even after speech falls back.
    const card = await Promise.race([
      loadReviewCard(item),
      new Promise<null>((resolve) => {
        deadline = setTimeout(() => resolve(null), 500);
      }),
    ]);
    if (card?.source !== "savi") return line;
    const { furigana } = splitCardSections(card.html);
    return spokenLine(item.lineText, furigana) || line;
  } catch {
    // Offline review can still use the device voice without a dictionary.
    return line;
  } finally {
    clearTimeout(deadline);
  }
}
