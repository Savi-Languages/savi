// Presentation helpers for the scene views.
//
// Pulled out of the .tsx because `packages/ui`'s vitest only collects
// `*.test.ts` — a component file is never tested, so anything with a decision
// in it has to live here. (sv-48's MediaPage.test.ts established the pattern.)

import type { GlossWord } from "../../lib/types";
import { unspaced } from "../../lib/chat/gloss";
import type {
  LearnerAct,
  SceneState,
  TranscriptLine,
} from "../../lib/chat/types";
import { NARRATOR, PLAYER } from "../../lib/chat/types";

/** Who a line should be attributed to on screen. */
export function speakerName(
  scene: SceneState | null,
  line: TranscriptLine,
): string {
  if (line.speaker === PLAYER) return "You";
  if (line.speaker === NARRATOR) return "";
  return (
    scene?.brief.cast.find((c) => c.id === line.speaker)?.name ?? line.speaker
  );
}

export type LineTone = "player" | "narration" | "speech";

export function toneOf(line: TranscriptLine): LineTone {
  if (line.speaker === PLAYER) return "player";
  if (line.speaker === NARRATOR || line.say.trim() === "") return "narration";
  return "speech";
}

/** Split a line into tappable words and the punctuation between them.
 *
 *  Kept as one pass so the rendered text is exactly the original — a
 *  reconstruction that drops a comma reads as a typo in the target language,
 *  which is the last place to introduce one. */
export interface Token {
  text: string;
  word: boolean;
}

/** For a language without spaces the words come from the SERVER: the
 *  surfaces `/v2/gloss` echoed after segmenting the line with savi-core's
 *  analyzer. Tokens built any other way would not be the ones a tap, a
 *  coverage count or an echo is matched against — a whole clause sent as
 *  `focusSurface` lapses nothing. Until those words arrive (the gloss is off
 *  the critical path), the platform's segmenter gives a provisional split, and
 *  without one the line renders as runs of letters, as it always did. */
export function tokenize(
  line: string,
  lang = "",
  words?: readonly GlossWord[],
): Token[] {
  if (unspaced(lang)) {
    const surfaces = (words ?? []).map((w) => w.word).filter((w) => w !== "");
    if (surfaces.length > 0) return bySurfaces(line, surfaces);
    const segmented = bySegmenter(line, lang);
    if (segmented) return segmented;
  }
  const out: Token[] = [];
  const re = /[\p{L}\p{N}'’-]+/gu;
  let last = 0;
  for (const m of line.matchAll(re)) {
    if (m.index > last)
      out.push({ text: line.slice(last, m.index), word: false });
    out.push({ text: m[0], word: true });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last), word: false });
  return out;
}

/** Longest-match the server's surfaces along the line. Anything between
 *  them (punctuation, a symbol the server dropped) is kept as plain text, so
 *  the rendered line is still exactly the original. */
function bySurfaces(line: string, surfaces: readonly string[]): Token[] {
  const longestFirst = [...new Set(surfaces)].sort(
    (a, b) => b.length - a.length,
  );
  const out: Token[] = [];
  let plain = "";
  let i = 0;
  while (i < line.length) {
    const hit = longestFirst.find((s) => line.startsWith(s, i));
    if (hit) {
      if (plain !== "") out.push({ text: plain, word: false });
      plain = "";
      out.push({ text: hit, word: true });
      i += hit.length;
    } else {
      plain += line[i];
      i += 1;
    }
  }
  if (plain !== "") out.push({ text: plain, word: false });
  return out;
}

function bySegmenter(line: string, lang: string): Token[] | null {
  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (
        l: string,
        o: { granularity: "word" },
      ) => {
        segment(s: string): Iterable<{ segment: string; isWordLike?: boolean }>;
      };
    }
  ).Segmenter;
  if (!Segmenter) return null;
  const out: Token[] = [];
  for (const { segment, isWordLike } of new Segmenter(lang, {
    granularity: "word",
  }).segment(line)) {
    out.push({ text: segment, word: !!isWordLike });
  }
  return out;
}

/** The gloss for one surface in a line, if the server offered one.
 *
 *  Matched case-insensitively on the echoed `word`, which is why /v2/gloss
 *  echoes it verbatim — no ordering assumptions. */
export function glossFor(
  words: GlossWord[] | undefined,
  surface: string,
): GlossWord | undefined {
  const want = surface.toLowerCase();
  return words?.find((w) => w.word.toLowerCase() === want);
}

/** Should this word carry a visible label without being asked?
 *
 *  Only when the learner turned auto-glossing on AND the server actually
 *  returned a label AND it did not decide the word was known. */
export function autoGlossed(
  word: GlossWord | undefined,
  autoGloss: boolean,
): boolean {
  return autoGloss && !!word?.gloss && word.skip === undefined;
}

/** How many of the learner's due words have come up, for a quiet indicator.
 *
 *  A plain count. It had a denominator twice — six committed words, then a
 *  quota — and both were a number the scene had no business promising. The
 *  scene owes nobody N words; it offers a register and counts what lands. */
export function coverageLabel(scene: SceneState | null): string {
  if (!scene || scene.coverage.lexicon.length === 0) return "";
  const n = Object.keys(scene.coverage.surfaced).length;
  return `${n} ${n === 1 ? "word" : "words"}`;
}

/** Whether the composer should offer to speak rather than type.
 *
 *  Speech only. A non-verbal action is written in the narration language and
 *  is not target-language production, so transcribing it would garble
 *  "I hand over my passport" into dialogue. */
export function canSpeak(
  mode: "speech" | "action",
  sttAvailable: boolean,
): boolean {
  return mode === "speech" && sttAvailable;
}

/** Build the act from the two composer fields.
 *
 *  The mapping is worth stating away from the component, because it is the
 *  one place the two fields can be crossed: `text` on a `LearnerAct` is
 *  ALWAYS the spoken half and `did` always the non-verbal one, regardless of
 *  which box each was typed in. In Do mode with an added line, that means the
 *  primary field becomes `did` and the added one becomes `text` — the
 *  opposite of Say mode, and a silent way to gloss stage directions as
 *  production if it were ever the other way round.
 *
 *  `null` when there is nothing to send. */
export function composeAct(
  mode: "speech" | "action",
  primary: string,
  secondary: string,
): LearnerAct | null {
  const first = primary.trim();
  const second = secondary.trim();
  if (first === "") return null;
  if (mode === "speech") {
    return second === ""
      ? { mode: "speech", text: first }
      : { mode: "speech", text: first, did: second };
  }
  return second === ""
    ? { mode: "action", text: first }
    : // Typed in Do mode, so the action happened first — the transcript renders
      // it above the line rather than under it.
      { mode: "speech", text: second, did: first, didFirst: true };
}
