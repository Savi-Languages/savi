import type { Bucket } from "./vocabulary";

// ── Annotated lines (GET /v2/episodes/{id}/annotated) ───────────────────

export interface AnnotatedToken {
  /** Account evidence, when supplied by a current cloud analyzer. */
  status?:
    | "known"
    | "studied"
    | "encountered"
    | "new_to_baseline"
    | "no_evidence"
    | null;
  reportable?: boolean;
  /** Raw analyzer components before dictionary compound merging. */
  parts?: { text: string; lemma?: string | null; reading?: string | null }[];
  /** Surface text exactly as it appears in the line. */
  text: string;
  /** Hiragana furigana reading — present only on kanji tokens. */
  reading?: string;
  /** Dictionary form — present only for content words. */
  lemma?: string;
  /** Learning bucket for word-status coloring (content words). */
  bucket?: Bucket;
}

export interface AnnotatedLine {
  index: number;
  tokens: AnnotatedToken[];
  /**
   * Desktop analyzer identities with the Known shield, before compound merging.
   */
  flagLemmas?: string[];
}

export interface AnnotatedResponse {
  lang: string;
  lines: AnnotatedLine[];
}

// ── Dictionary (GET /v2/dict/{lang}/{term}) ─────────────────────────────

export interface DictSense {
  /** Part-of-speech tags for this sense. */
  pos: string[];
  /** English glosses. */
  glosses: string[];
}

export interface DictEntry {
  /** Kanji form(s); empty for kana-only words. */
  kanji: string[];
  /** Kana reading(s). */
  readings: string[];
  senses: DictSense[];
}

export interface DictResponse {
  metadata?: {
    common: boolean;
    frequencyBand: { min: number; max: number; source: string } | null;
    kanjiLevels: { kanji: string; level: number }[];
    levelSource: string;
  };
  lang: string;
  term: string;
  entries: DictEntry[];
}
