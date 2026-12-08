import type { SidecarLine } from "./types";

/**
 * A display-only thought made from neighbouring caption cues.
 *
 * Caption files often split one spoken idea over several short timed cues.
 * We keep each cue (and therefore its timing, word lookup, and active-line
 * identity) intact, but render natural continuations together in the player.
 */
export interface TranscriptGroup {
  /** Array positions in the source sidecar, used by playback/scroll state. */
  positions: number[];
  lines: SidecarLine[];
  startMs: number;
  endMs: number;
}

const TERMINAL = /[.?!。！？…][\p{Pe}\p{Pf}"']*$/u;
const SPEAKER_CUE =
  /^(?:[-–—－―]\s+|[-－―]?\s*[（(][^（）()\n]{1,35}[）)])/u;
const POLITE_ENDING = /(?:ます|ました|ません|です|でした)$/u;
const JAPANESE_NOUN_START = /^[\p{Script=Han}\p{Script=Katakana}]/u;
const MAX_GAP_MS = 2_500;
const MAX_LINES = 3;
const MAX_CHARS = 96;
const MAX_SPAN_MS = 12_000;

function canContinue(
  previous: SidecarLine,
  next: SidecarLine,
  group: TranscriptGroup,
): boolean {
  const end = previous.text.trimEnd();
  const start = next.text.trimStart();
  if (TERMINAL.test(end) || SPEAKER_CUE.test(start)) return false;
  // Japanese subtitles often omit the full stop. Preserve two distinct cues
  // after a polite ending, while still joining continuations such as ますが.
  if (POLITE_ENDING.test(end) && JAPANESE_NOUN_START.test(start)) return false;
  if (next.startMs - previous.endMs > MAX_GAP_MS) return false;
  if (group.lines.length >= MAX_LINES) return false;
  if (next.endMs - group.startMs > MAX_SPAN_MS) return false;
  return (
    group.lines.reduce((count, line) => count + line.text.length, 0) +
      next.text.length <=
    MAX_CHARS
  );
}

/**
 * Group only adjacent, clearly continuing source captions. Never mutates them.
 */
export function groupTranscriptLines(
  lines: readonly SidecarLine[],
  dialogue?: readonly number[] | null,
): TranscriptGroup[] {
  const groups: TranscriptGroup[] = [];
  for (const [position, line] of lines.entries()) {
    const previous = groups[groups.length - 1];
    const previousLine = previous?.lines[previous.lines.length - 1];
    // Sound descriptions keep their own timestamp and bookmark target.
    const spoken =
      !dialogue ||
      (dialogue[position] === position &&
        dialogue[position - 1] === position - 1);
    if (
      spoken &&
      previous &&
      previousLine &&
      canContinue(previousLine, line, previous)
    ) {
      previous.positions.push(position);
      previous.lines.push(line);
      previous.endMs = line.endMs;
      continue;
    }
    groups.push({
      positions: [position],
      lines: [line],
      startMs: line.startMs,
      endMs: line.endMs,
    });
  }
  return groups;
}

// A cue can end in a comma or a decomposed accent. Keep French elisions
// and split hyphenated words attached, as well as Japanese and Chinese text.
const SPACED_END =
  /[\p{Script=Latin}\p{Script=Hangul}\p{N}]\p{M}*[,;:)\]”"]*$/u;
const SPACED_START = /^[("“¿¡\[]*[\p{Script=Latin}\p{Script=Hangul}\p{N}]/u;
export function transcriptJoiner(previous: string, next: string): string {
  return SPACED_END.test(previous) && SPACED_START.test(next) ? " " : "";
}

/** Join the visible captions without introducing spaces into Japanese text. */
export function transcriptGroupText(lines: readonly SidecarLine[]): string {
  return lines.reduce(
    (text, line) =>
      `${text}${text ? transcriptJoiner(text, line.text) : ""}${line.text}`,
    "",
  );
}
