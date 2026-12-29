import type { WpmThreshold } from "../lib/showSim";

const KNOWN_RED_BELOW = 0.7;

export function knownPctClass(knownRatio: number): string {
  return knownRatio < KNOWN_RED_BELOW ? "text-danger" : "text-text";
}

export function wpmClass(wordsPerMinute: number, wpm: WpmThreshold): string {
  return wordsPerMinute > wpm.thresholdWpm ? "text-danger" : "text-text";
}
