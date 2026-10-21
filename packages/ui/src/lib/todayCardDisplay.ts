import { cardSections } from "./reviewCard";

// Today has separate preferences while the established review modes stay intact.
const { audio: _audio, screenshot: _screenshot, ...details } = cardSections;
export const todayDetailSections = details;
export type TodayDetailSection = keyof typeof todayDetailSections;
export const todayFrontSections = { origin: "Show and episode", audio: "Original audio", sentence: "Original sentence hint" };
export const todayBackSections = { origin: "Show and episode", audio: "Original audio", sentence: "Original sentence", sentenceMeaning: "Sentence meaning", japaneseDefinition: "Word definition in Japanese", ...todayDetailSections };
export interface TodayCardDisplay {
  front: Record<keyof typeof todayFrontSections, boolean>;
  back: Record<keyof typeof todayBackSections, boolean>;
}
const defaults: TodayCardDisplay = {
  front: { origin: true, audio: true, sentence: false },
  back: { origin: true, audio: true, sentence: true, sentenceMeaning: true, japaneseDefinition: false, reading: true, pitch: true, meaning: true,
    kanji: true, examples: true, similar: true, opposites: true, note: true, furigana: true, context: true },
};
const key = (scope: string) => `savi.today.cardDisplay.v1:${scope}`;
export function readTodayCardDisplay(scope: string): TodayCardDisplay {
  let saved: Partial<TodayCardDisplay> = {};
  try { saved = JSON.parse(localStorage.getItem(key(scope)) ?? "{}"); } catch { /* use defaults */ }
  return Object.fromEntries(Object.entries(defaults).map(([side, fields]) => [side,
    Object.fromEntries(Object.entries(fields).map(([field, value]) => {
      const fields = saved?.[side as keyof TodayCardDisplay] as Record<string, unknown> | undefined;
      const setting = fields?.[field];
      return [field, typeof setting === "boolean" ? setting : value];
    })),
  ])) as unknown as TodayCardDisplay;
}
export function saveTodayCardDisplay(scope: string, value: TodayCardDisplay): void {
  try { localStorage.setItem(key(scope), JSON.stringify(value)); } catch { /* usable for this session */ }
}
