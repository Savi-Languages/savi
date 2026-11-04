// What a scene writes back into the learning log.
//
// Everything goes through the existing `POST /v2/events/heard`: the cloud
// tokenizes the text with the same savi-core analyzer the daemon runs, so the
// client never needs a lemmatizer. No new endpoint, and no new Level-1
// encounter context — the modality rides on the SOURCE
// (`chat:<modality>:<sceneId>`), which savi-core's `bare_for_source` routes to
// the right depth weight.
//
// The rules encoded here, all founder decisions:
//   - A line SHOWN and the same line SPOKEN are two separate encounters.
//     Reading a sentence and hearing it are different retrievals, and for a
//     listening-first product the difference is the product.
//   - Learner production counts whenever the word is uttered, not only when
//     it was used correctly. Correctness is not something this layer judges.
//   - A word the learner copied off the screen is still recorded, but as
//     `echo` (see echo.ts), because being cued is weaker evidence.
//
// This module builds payload DESCRIPTIONS. It performs no I/O — the caller
// hands them to the offline queue, which is what keeps a scene playable in a
// test with no network.

import type { GlossWord, HeardTextPayload } from "../types";
import { splitProduction } from "./echo";
import type { VisibleWord } from "./echo";
import type { TranscriptLine } from "./types";

export type ChatModality = "read" | "heard" | "spoken" | "echo";

/** `chat:<modality>:<sceneId>` — the string savi-core routes on. */
export function chatSource(modality: ChatModality, sceneId: string): string {
  return `chat:${modality}:${sceneId}`;
}

/** An NPC or narrator line the learner was SHOWN. */
export function npcReadPayload(
  lang: string,
  sceneId: string,
  line: TranscriptLine,
): HeardTextPayload | null {
  if (line.say.trim() === "") return null;
  return {
    lang,
    text: line.say,
    source: chatSource("read", sceneId),
    occurredAtMs: line.atMs,
  };
}

/** The same line, SPOKEN aloud by the app. A second, separate encounter.
 *
 *  `atMs` is when it was played, not when it was written: in audio-first mode
 *  the two can be far apart, and the encounter should record when the learner
 *  actually heard it. */
export function npcHeardPayload(
  lang: string,
  sceneId: string,
  line: TranscriptLine,
  playedAtMs: number,
): HeardTextPayload | null {
  if (line.say.trim() === "") return null;
  return {
    lang,
    text: line.say,
    source: chatSource("heard", sceneId),
    occurredAtMs: playedAtMs,
  };
}

/** The learner's own speech, split into recalled and copied.
 *
 *  Two payloads at most, because `/v2/events/heard` applies one source to a
 *  post. Each carries the WHOLE sentence, with `onlySurfaces` naming the words
 *  of its own modality.
 *
 *  Each used to carry only its own words, joined with spaces — and the
 *  analyzer then read a sentence nobody said. In a language without spaces
 *  that changes the analysis itself: `昨日、学校へ行った。` is 行く, while the
 *  rejoined `昨日 、 学校 へ 行っ た 。` reads as 行う. The surfaces here come from
 *  the same analyzer run over the same sentence (the gloss pass), so the
 *  filter lines up with the tokens the cloud finds. */
export function playerSpokenPayloads(
  lang: string,
  sceneId: string,
  line: string,
  words: GlossWord[],
  visible: VisibleWord[],
  atMs: number,
): HeardTextPayload[] {
  if (line.trim() === "") return [];
  const split = splitProduction(words, visible, atMs);
  const out: HeardTextPayload[] = [];
  for (const modality of ["spoken", "echo"] as const) {
    const surfaces = split[modality]
      .map((w) => w.word)
      .filter((w) => w.trim() !== "");
    if (surfaces.length === 0) continue;
    out.push({
      lang,
      text: line,
      source: chatSource(modality, sceneId),
      occurredAtMs: atMs,
      onlySurfaces: surfaces,
    });
  }
  return out;
}

/** A word the learner tapped to reveal — an attempted retrieval that failed.
 *
 *  The line is posted with the tapped word named as the focus, exactly as the
 *  reviewer does for a card's own word. No `hoverDwellMs`: a tap has no
 *  measured dwell, and per savi-core's contract an absent dwell keeps the
 *  pre-2026-08 treatment, so `hover_lapse` cannot fire on a gesture we never
 *  timed. */
export function tapGlossPayload(
  lang: string,
  sceneId: string,
  line: TranscriptLine,
  word: string,
  tappedAtMs: number,
): HeardTextPayload {
  return {
    lang,
    text: line.say,
    source: chatSource("read", sceneId),
    // When the TAP happened. `line.atMs` put a tap on a resumed scene days in
    // the past — a lapse inserted behind every later event, forcing a full
    // refold.
    occurredAtMs: tappedAtMs,
    // The line's other words were already counted when it was shown. Sent
    // again as Bare `chat:read`, every tap inflated them; as incidental
    // co-occurrence they are the shallow contact they actually were.
    encounterContext: "line_incidental",
    focusSurface: word,
    focusContext: "hover_glossed",
  };
}

/** The learner's line when it could not be glossed.
 *
 *  Splitting production into recalled and copied needs lemmas, and a failed
 *  gloss has none — which used to mean the learner's own production was
 *  dropped entirely. The server tokenizes the text itself, so the line is
 *  still recorded, at the LOWER of the two weights: with nothing to say
 *  whether a word was on screen, claiming it was recalled would be the
 *  overclaim. */
export function playerUnsplitPayload(
  lang: string,
  sceneId: string,
  text: string,
  atMs: number,
): HeardTextPayload | null {
  if (text.trim() === "") return null;
  return {
    lang,
    text,
    source: chatSource("echo", sceneId),
    occurredAtMs: atMs,
  };
}

/** A label the app showed unprompted, because the learner asked for
 *  auto-glossing below their threshold. Passive restudy, not a retrieval. */
export function autoGlossPayload(
  lang: string,
  sceneId: string,
  line: TranscriptLine,
  word: string,
): HeardTextPayload {
  return {
    lang,
    text: line.say,
    source: chatSource("read", sceneId),
    occurredAtMs: line.atMs,
    focusSurface: word,
    focusContext: "glossed",
  };
}
