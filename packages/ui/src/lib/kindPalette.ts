// The activity-kind palette, read from CSS rather than duplicated here.
//
// Recharts takes colours as props, not classes, so the chart layer needs the
// literal values in JS. Reading them back off `:root` keeps theme.css the one
// source of truth — change a colour there and the charts follow, with no
// second list to forget.
//
// (theme.css uses `@theme static` precisely so these variables are emitted
// even though no utility class references them.)

import type { ActivityKind } from "@savi/shared";
import { KIND_ORDER } from "./localDays";
import type { EngagementByKind } from "./localDays";

/** Fallbacks for a non-DOM context (tests, SSR) — kept equal to theme.css. */
const FALLBACK: Record<ActivityKind, string> = {
  flashcard: "#a78bfa",
  chat: "#f472b6",
  watch: "#4cc2ff",
  relisten: "#34d399",
  listen: "#fbbf24",
  ambient: "#6b7280",
};

/** How each kind is labelled and explained in a legend. The parenthetical is
 *  the point of the whole taxonomy: these are depths, not just categories. */
export const KIND_META: Record<ActivityKind, { label: string; hint: string }> =
  {
    flashcard: { label: "Review", hint: "deliberate retrieval" },
    chat: { label: "Scenes", hint: "speaking in a situation" },
    watch: { label: "Watching", hint: "subtitles on screen" },
    relisten: { label: "Re-listening", hint: "condensed audio" },
    listen: { label: "Listening", hint: "audio only, in the background" },
    ambient: { label: "Ambient", hint: "picked up around you" },
  };

/** The `EngagementByKind` field each kind accumulates into. */
export const KIND_FIELD: Record<ActivityKind, keyof EngagementByKind> = {
  flashcard: "flashcardMs",
  chat: "chatMs",
  watch: "watchMs",
  relisten: "relistenMs",
  listen: "listenMs",
  ambient: "ambientMs",
};

let cache: Record<ActivityKind, string> | null = null;

/** Resolved kind → hex, in depth-ladder order. Memoized; the theme is static
 *  at runtime (dark only, no toggle). */
export function kindColors(): Record<ActivityKind, string> {
  if (cache) return cache;
  if (typeof document === "undefined") return FALLBACK;
  const root = getComputedStyle(document.documentElement);
  const out = {} as Record<ActivityKind, string>;
  for (const kind of KIND_ORDER) {
    out[kind] =
      root.getPropertyValue(`--color-kind-${kind}`).trim() || FALLBACK[kind];
  }
  cache = out;
  return out;
}

/** Keep brief activity distinct from a zero in minute-based displays. */
export function minuteAmount(minutes: number): string {
  return minutes > 0 && minutes < 1 ? "<1" : String(Math.round(minutes));
}

/** Human-readable duration: "1h 24m", "38m", "45s". Zero reads as an em dash
 *  so an empty day doesn't shout "0m" in a table. */
export function formatDuration(ms: number): string {
  if (ms <= 0) return "—";
  if (ms < 1000) return "<1s";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (ms < 60_000) return "<1m";
  const totalMinutes = Math.round(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}
