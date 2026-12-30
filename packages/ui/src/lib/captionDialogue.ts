import { matchesLanguage } from "./languageTag";

type Caption = { text: string; startMs?: number };

// Japanese SDH uses parentheses for sounds and speakers. Some transcripts
// also enclose actual dialogue, so only discard recognizable sound labels.
const japaneseSound =
  /(?:音|悲鳴|サイレン|ノック|アナウンス|どよめき|拍手|笑い声|鳴き声|足声|息遣い|ため息|着信|音楽|ＢＧＭ|BGM)$/iu;

function dialogueText(text: string, japanese: boolean) {
  const plain = text
    .replace(/\[[^\[\]]*\]|［[^［］]*］/gu, " ")
    .replace(/（([^（）]+)）|\(([^()]+)\)/gu, (label, full, half) =>
      japanese && japaneseSound.test((full ?? half).trim()) ? " " : label,
    );
  // Music notes and punctuation alone carry no spoken words. Keep lyrics,
  // dialogue after a speaker label, and even a single intelligible kana.
  return /[\p{L}\p{N}]/u.test(plain.replace(/[ーｰ]/gu, "")) ? plain : "";
}

export function spokenCaptionText(text: string, language?: string | null) {
  return dialogueText(text, matchesLanguage(language, "ja"));
}

export function isSpokenCaption(text: string, language?: string | null) {
  return !!spokenCaptionText(text, language);
}

/** Previous timed dialogue at each subtitle index. Built once per episode. */
export function captionDialoguePositions(
  cues: readonly Caption[],
  language: string | undefined,
): readonly number[] {
  const japanese = matchesLanguage(language, "ja");
  let previous = -1;
  return cues.map(({ text, startMs }, index) => {
    if (startMs !== undefined && dialogueText(text, japanese)) previous = index;
    return previous;
  });
}
