import type { Dispatch, RefObject, SetStateAction } from "react";
import { storeRating } from "../RatingRecovery";
import { useCallback, useEffect, useRef } from "react";
import { api, queue } from "../../lib/instances";
import { guardAccount, optionalAccountSubject } from "../../lib/accountSubject";
import { learnerKey, observe } from "../../lib/localEvidence";
import { reviewForecast } from "../../lib/reviewForecast";
import {
  buildRatePayload,
  currentCard,
  undo,
  rate,
  viewOrdinal,
  type SessionState,
} from "../../lib/reviewSession";
import type { ReviewRatePayload } from "../../lib/types";

import { newId, type Phase } from "./reviewSession";

export function useReviewRatings({
  lang,
  setPhase,
  forecast,
  cancelAudio,
  checkOwner,
}: {
  lang: string;
  setPhase: Dispatch<SetStateAction<Phase>>;
  forecast: RefObject<ReturnType<typeof reviewForecast> | undefined>;
  cancelAudio(): void;
  checkOwner: ReturnType<typeof guardAccount>;
}) {
  // The rating you just gave, held back until you move on.
  //
  // Ratings are append-only and immutable once written (hard constraint #3),
  // so the only honest undo is one where the wrong rating was never appended.
  // Holding exactly one back costs nothing — the flush happens on the very
  // next rating, on finishing, and on teardown — and buys a real correction
  // without a retraction event or a replay that skips records.
  const pendingRef = useRef<{
    payload: ReviewRatePayload;
    owner: string;
    scope: string;
    score?: () => void;
  } | null>(null);

  const flushPending = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    const review = pending.payload.review;
    if (
      review.lang === "ja" &&
      pending.scope === queue.currentScope() &&
      pending.owner === optionalAccountSubject(api.token)
    ) {
      pending.score?.();
      observe(
        learnerKey(),
        [review.lemma],
        review.direction === "production" ? "production" : "reading",
        (["again", "hard", "good", "easy"] as const)[review.rating - 1],
        review.occurredAtMs,
        review.id,
      );
    }
    void storeRating({ ...pending, ts: Date.now() });
  }, []);

  // A closed tab must not eat the last rating of the session.
  useEffect(() => {
    const onHide = () => {
      flushPending();
      // A page restored from the back/forward cache still has its React state.
      setPhase((previous) =>
        previous.name === "review" && previous.session.past.length
          ? { name: "review", session: { ...previous.session, past: [] } }
          : previous,
      );
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      flushPending();
    };
  }, [flushPending]);

  const applyRate = useCallback(
    (session: SessionState, rating: number) => {
      try {
        checkOwner();
      } catch {
        setPhase({
          name: "error",
          message: "Reopen Flashcards for this account.",
        });
        return;
      }
      // Only this new rating can still be undone after the previous write.
      const { state, rated } = rate({ ...session, past: [] }, rating);
      if (!rated) return;
      flushPending();
      const owner = optionalAccountSubject(api.token);
      const scope = queue.currentScope();
      if (!owner || !scope) {
        setPhase({ name: "error", message: "Sign in to save your rating." });
        return;
      }
      const payload = buildRatePayload(
        rated,
        lang,
        Date.now(),
        newId(),
        newId(),
      );
      const card = currentCard(session);
      const record = forecast.current;
      const score =
        card && record && session.slot === 0 && viewOrdinal(session) === 0
          ? () => record.commit(card, rating)
          : undefined;
      pendingRef.current = { owner, scope, payload, score };
      if (state.pos !== session.pos) cancelAudio();
      setPhase({
        name: "review",
        session: state,
      });
    },
    [cancelAudio, checkOwner, lang, flushPending],
  );

  const applyUndo = useCallback(
    (session: SessionState) => {
      if (!pendingRef.current) return;
      const { state, undone } = undo(session);
      if (!undone) return;
      // Only the held-back rating is undoable. Anything older has already been
      // written, and rewriting history is exactly what the event log forbids.
      pendingRef.current = null;
      if (state.pos !== session.pos) cancelAudio();
      setPhase({ name: "review", session: state });
    },
    [cancelAudio],
  );
  return { flushPending, applyRate, applyUndo };
}
