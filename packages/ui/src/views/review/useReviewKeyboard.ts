import type { useReviewAudio } from "./useReviewAudio";
import { visibleGrades } from "../../lib/gradeDisplay";
import { useEffect } from "react";
import { frontAudioEnabled } from "../../lib/reviewCard";
import {
  currentCard,
  keyAction,
  type SessionState,
} from "../../lib/reviewSession";
import { type Phase, type Presented } from "./reviewSession";
import { isTypingTarget } from "./CardStage";

export function useReviewKeyboard({
  phase,
  reveal,
  applyUndo,
  presentedFor,
  playLine,
  canSpeak,
  resolving,
  playWord,
  applyRate,
}: {
  phase: Phase;
  reveal(session: SessionState): void;
  applyUndo(session: SessionState): void;
  presentedFor(session: SessionState): Presented;
  playLine: ReturnType<typeof useReviewAudio>["playLine"];
  playWord: ReturnType<typeof useReviewAudio>["playWord"];
  canSpeak: boolean;
  resolving: boolean;
  applyRate(session: SessionState, rating: number): void;
}) {
  // Hotkeys: Space/Enter flip, visible grades rate (Space = Remembered).
  useEffect(() => {
    if (phase.name !== "review") return;
    const session = phase.session;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        isTypingTarget(e.target)
      )
        return;
      if (
        (e.key === " " || e.key === "Enter") &&
        e.target instanceof Element &&
        e
          .composedPath()
          .some(
            (node) =>
              node instanceof Element &&
              node.matches("button, a[href], [role=button]"),
          )
      )
        return;
      const action = keyAction(session, e.key);
      if (!action) return;
      e.preventDefault();
      if (action.type === "flip") {
        reveal(session);
      } else if (action.type === "undo") {
        applyUndo(session);
      } else if (action.type === "replay" || action.type === "replay-line") {
        const card = currentCard(session);
        const { context, line } = presentedFor(session);
        if (
          card &&
          (card.direction === "comprehension" || session.flipped) &&
          (session.flipped || frontAudioEnabled())
        ) {
          if (action.type === "replay" && canSpeak) {
            if (!resolving) playWord(card.lemma);
          } else if (line) {
            // A recording can still play on a device with no word voice.
            playLine(line, context?.surface);
          }
        }
      } else {
        if (visibleGrades().some((grade) => grade.rating === action.rating)) {
          applyRate(session, action.rating);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    phase,
    reveal,
    applyRate,
    applyUndo,
    presentedFor,
    playWord,
    playLine,
    canSpeak,
    resolving,
  ]);
}
