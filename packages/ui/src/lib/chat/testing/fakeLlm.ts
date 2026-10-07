// A scripted LLM for tests — the TS counterpart of savi-cloud's `ai::FakeLlm`.
//
// Scenes are the hardest thing in the app to test, because the interesting
// behaviour (does the brevity gate fire, does an isolated character stay
// ignorant, does coverage advance) is all downstream of a model's output. So
// the model becomes an input: script what each call returns and assert what
// the loop did with it.

import type { LlmPort, LlmReply, LlmRequest } from "../llm";

type Match = (req: LlmRequest) => boolean;

interface Rule {
  match: Match;
  replies: string[];
  /** Once exhausted, the last reply repeats — a scene runs many beats and
   *  most tests care about one of them. */
}

export class FakeLlm implements LlmPort {
  private rules: Rule[] = [];
  private fallback: string | null = null;
  private log: LlmRequest[] = [];

  /** Reply to any call whose label starts with `prefix`. */
  on(prefix: string, ...replies: string[]): this {
    this.rules.push({
      match: (r) => (r.label ?? "").startsWith(prefix),
      replies: [...replies],
    });
    return this;
  }

  /** Reply to any call matching an arbitrary predicate. */
  when(match: Match, ...replies: string[]): this {
    this.rules.push({ match, replies: [...replies] });
    return this;
  }

  /** Reply to anything not otherwise matched. */
  otherwise(reply: string): this {
    this.fallback = reply;
    return this;
  }

  /** Every request made, in order — the call graph, for latency assertions. */
  calls(): LlmRequest[] {
    return this.log;
  }

  labels(): string[] {
    return this.log.map((r) => r.label ?? "");
  }

  /** The full text of every prompt sent to `label`, for leak assertions. */
  promptsFor(prefix: string): string[] {
    return this.log
      .filter((r) => (r.label ?? "").startsWith(prefix))
      .map((r) => r.messages.map((m) => m.content).join("\n"));
  }

  async complete(req: LlmRequest): Promise<LlmReply> {
    this.log.push(req);
    for (const rule of this.rules) {
      if (!rule.match(req)) continue;
      const text =
        rule.replies.length > 1 ? rule.replies.shift()! : rule.replies[0];
      return {
        text: text ?? "",
        truncated: false,
        provider: "fake",
        model: "fake",
      };
    }
    if (this.fallback !== null) {
      return {
        text: this.fallback,
        truncated: false,
        provider: "fake",
        model: "fake",
      };
    }
    throw new Error(`FakeLlm: unscripted call ${JSON.stringify(req.label)}`);
  }
}

/** A gloss port that answers from a lemma table, with everything else unknown.
 *
 *  Deliberately simple: real glossing is a server-side lemmatizer, and a test
 *  double that tried to imitate it would be testing the double. */
export class FakeGloss {
  constructor(
    /** surface (lowercased) → lemma. */
    private lemmas: Record<string, string> = {},
    /** lemma → proficiency in [0,1]. Absent = 0 (unknown). */
    private proficiency: Record<string, number> = {},
    private threshold = 0.8,
  ) {}

  async line(req: { words: string[] }) {
    return {
      words: req.words.map((word) => {
        const lemma = this.lemmas[word.toLowerCase()] ?? word.toLowerCase();
        const p = this.proficiency[lemma] ?? 0;
        return p >= this.threshold
          ? { word, lemma, proficiency: p, skip: "known" as const }
          : { word, lemma, proficiency: p, gloss: `gloss:${lemma}` };
      }),
      threshold: this.threshold,
      generatedAt: 0,
    };
  }
}
