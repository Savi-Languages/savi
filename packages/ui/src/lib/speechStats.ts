// Speech-exposure accrual for measured WPM (SV-30).
//
// The playback tracker already decides which lines the user actually HEARD
// (≥ half played); this accumulates their durations and token counts between
// engagement-clock flushes, so each ≤5-minute session chunk carries the
// speech that played during it. Line spans in a condensed episode are
// sequential, so summing durations IS the overlap-merged speech time.

/** Raw whitespace tokens — the show-simulation WPM convention (function words
 *  count, no analyzer involved). */
export function countSpokenTokens(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export interface HeardLineLike {
  startMs: number;
  endMs: number;
  text: string;
}

export interface SpeechStats {
  speakingMs: number;
  spokenTokenCount: number;
}

export class SpeechAccumulator {
  private speakingMs = 0;
  private spokenTokenCount = 0;

  /** A degenerate line (blank text or no span) carries no speech: counting
   *  its lone half would skew the ratio, so it contributes nothing. */
  addLine(line: HeardLineLike): void {
    const durationMs = line.endMs - line.startMs;
    const tokens = countSpokenTokens(line.text);
    if (durationMs <= 0 || tokens === 0) return;
    this.speakingMs += durationMs;
    this.spokenTokenCount += tokens;
  }

  /** Take everything accrued since the last drain — or `undefined` unless BOTH
   *  halves are positive (a WPM datum needs both; the server drops a lone half
   *  anyway, so never send one). */
  drain(): SpeechStats | undefined {
    const out =
      this.speakingMs > 0 && this.spokenTokenCount > 0
        ? {
            speakingMs: this.speakingMs,
            spokenTokenCount: this.spokenTokenCount,
          }
        : undefined;
    this.speakingMs = 0;
    this.spokenTokenCount = 0;
    return out;
  }
}
