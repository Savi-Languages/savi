import { readingAccountScope } from "../../lib/readingRepository";
import {
  reviewPreferences,
  roamingReviewSize,
  saveReviewPreferences,
} from "../../lib/reviewPreferences";
import { useCallback, useEffect, useRef, useState } from "react";
import { trackAnalyticsEvent } from "../../lib/analytics";
import { api } from "../../lib/instances";
import { guardAccount } from "../../lib/accountSubject";
import { evidenceReader } from "../../lib/localEvidence";
import { personalPractice } from "../../lib/personalPractice";
import {
  onPlacementSaved,
  placementKey,
  readPlacement,
  type Placement,
} from "../../lib/placement";
import { reviewForecast } from "../../lib/reviewForecast";
import {
  clampSessionSize,
  DEFAULT_SESSION_SIZE,
  startSession,
} from "../../lib/reviewSession";
import type { ReviewDirection } from "../../lib/types";

import {
  type Phase,
  previousSize,
  rememberSize,
  SIZE_SETTING_KEY,
} from "./reviewSession";

export function useReviewSetup(lang: string) {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const check = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    check();
    return () => {
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, []);
  const [phase, setPhase] = useState<Phase>({ name: "setup" });
  const initial = () => {
    try {
      return reviewPreferences(readingAccountScope(), lang);
    } catch {
      return undefined;
    }
  };
  const [mode, changeMode] = useState<ReviewDirection>(
    () => initial()?.mode ?? "comprehension",
  );
  const setMode = (mode: ReviewDirection) => {
    changeMode(mode);
    saveReviewPreferences(readingAccountScope(), lang, { mode });
  };
  const [size, setSize] = useState(() => initial()?.size ?? previousSize());
  // Last-choice default: the roaming setting arrives async; only adopt it if
  // the user hasn't already touched the slider this visit.
  const sizeTouched = useRef(false);
  const [estimateError, setEstimateError] = useState(false);
  const [estimateSaving, setEstimateSaving] = useState(false);
  const [estimates, setEstimates] = useState(false);
  const estimatesTouched = useRef(false);
  const placement = useRef<Placement | undefined>(undefined);
  const ranks = useRef<Promise<Map<string, number> | undefined> | undefined>(
    undefined,
  );
  const forecast = useRef<ReturnType<typeof reviewForecast> | undefined>(
    undefined,
  );

  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    const check = guardAccount(api);
    // Keep the space reserved while roaming preferences arrive. A stalled
    // server must never prevent starting a session or move a live slider.
    const useDefault = () => {
      if (!cancelled) setSize((old) => old ?? DEFAULT_SESSION_SIZE);
    };
    const timer = window.setTimeout(useDefault, 1800);
    function adopt(result?: Placement) {
      if (!result || (placement.current?.at ?? 0) >= result.at) return;
      placement.current = result;
      ranks.current = import("../../lib/studyFrequency")
        .then((index) => index.ranks)
        .catch(() => undefined);
    }
    const unsubscribe = onPlacementSaved((result) => {
      try {
        check();
      } catch {
        return;
      }
      adopt(result);
    });
    api
      .getSettings("flashcards")
      .then((res) => {
        if (cancelled) return;
        const value = res.settings?.["review"]?.value as
          { showRecallEstimates?: unknown } | undefined;
        check();
        adopt(readPlacement(res.settings?.[placementKey]?.value));
        const current = roamingReviewSize(value);
        if (!sizeTouched.current && current !== undefined) {
          rememberSize(check, current);
          setSize((old) => old ?? current);
        }
        const recall =
          res.settings?.["review.showRecallEstimates"]?.value ??
          value?.showRecallEstimates;
        if (!estimatesTouched.current && typeof recall === "boolean")
          setEstimates(recall);
      })
      .catch(() => {
        // The default below keeps review available offline.
      })
      .finally(() => {
        clearTimeout(timer);
        useDefault();
      });
    return () => {
      cancelled = true;
      unsubscribe();
      clearTimeout(timer);
    };
  }, [online]);

  const start = useCallback(() => {
    if (size === undefined) return;
    setPhase({ name: "loading" });
    const assertSameAccount = guardAccount(api);
    if (sizeTouched.current) {
      rememberSize(assertSameAccount, size);
      void api.putSetting(SIZE_SETTING_KEY, size, Date.now()).catch(() => {
        // rememberSize has already saved the choice on this device.
      });
    }
    api
      .getReviewSession(lang, size, mode)
      .then(async (res) => {
        // A cold start can return cards before the frequency index loads.
        // Resolve both before freezing the predictions for this session.
        const index = lang === "ja" ? await ranks.current : undefined;
        assertSameAccount();
        if (res.cards.length === 0) {
          setPhase({ name: "empty" });
        } else {
          trackAnalyticsEvent({
            event: "flashcard_session_started",
            properties: { card_count: res.cards.length },
          });
          const cards =
            lang === "ja"
              ? personalPractice(res.cards, evidenceReader(), Date.now())
              : res.cards;
          forecast.current =
            lang === "ja"
              ? reviewForecast(cards, placement.current, index)
              : undefined;
          setPhase({ name: "review", session: startSession(cards) });
        }
      })
      .catch((e: unknown) => {
        setPhase({
          name: "error",
          message: e instanceof Error ? e.message : String(e),
        });
      });
  }, [lang, size, mode]);
  function setSessionSize(value: number) {
    sizeTouched.current = true;
    const size = clampSessionSize(value);
    setSize(size);
    saveReviewPreferences(readingAccountScope(), lang, { size });
  }

  async function saveEstimates(enabled: boolean) {
    // Preserve keyboard focus while saving so Escape and Tab
    // still work. React controls the value during repeat taps.
    if (estimateSaving) return;
    estimatesTouched.current = true;
    setEstimates(enabled);
    setEstimateSaving(true);
    setEstimateError(false);
    try {
      await api.putSetting("review.showRecallEstimates", enabled, Date.now());
    } catch {
      setEstimates(!enabled);
      setEstimateError(true);
    } finally {
      setEstimateSaving(false);
    }
  }

  return {
    online,
    phase,
    setPhase,
    mode,
    setMode,
    size,
    setSessionSize,
    start,
    estimates,
    estimateSaving,
    estimateError,
    saveEstimates,
    forecast,
  };
}
