import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  acceptsModel,
  AI_PROVIDERS,
  effectiveModel,
  findProvider,
  isAiProvider,
  providerIds,
  providerName,
} from "./aiProviders";

describe("aiProviders", () => {
  it("mirrors savi-cloud's SEALED_PROVIDERS exactly", () => {
    // The ids are the join between an api_keys row and an ai.rs chain entry.
    // A typo stores a key the chain silently never looks at, so pin the set.
    expect(providerIds().sort()).toEqual(
      ["anthropic", "cerebras", "deepl", "gemini", "groq", "openai", "openrouter"].sort(),
    );
  });

  it("agrees with ai.rs about the model each key is spent on", () => {
    // `defaultModel` renders as "model (default X)" and as the effective
    // model beside every stored key, so it is a claim about what the cloud
    // will actually call. It drifted once already: three ids here outlived
    // the models themselves and every chain entry 404'd. Read the Rust and
    // compare rather than trusting two hand-maintained lists to agree.
    const aiRs = fileURLToPath(new URL("../../../../crates/savi-cloud/src/ai.rs", import.meta.url));
    if (!existsSync(aiRs)) {
      // packages/ui is consumed as source; a checkout without the crates is
      // not a failure, it is a different tree.
      console.warn(`skipping: ${aiRs} not present`);
      return;
    }
    const rust = readFileSync(aiRs, "utf8");
    const defaults: Record<string, string> = {};
    for (const [, name, model] of rust.matchAll(/const DEFAULT_([A-Z]+)_MODEL: &str = "([^"]+)"/g)) {
      defaults[name.toLowerCase()] = model;
    }
    // OpenRouter is a list; the chain tries its first entry first.
    const list = rust.match(/const DEFAULT_OPENROUTER_MODELS: &\[&str\] = &\["([^"]+)"/);
    if (list) defaults.openrouter = list[1];

    // Guard the parse itself: a rename in ai.rs must fail loudly here rather
    // than silently matching nothing and passing.
    expect(Object.keys(defaults).sort()).toEqual(
      ["anthropic", "cerebras", "gemini", "groq", "openai", "openrouter"].sort(),
    );
    for (const p of AI_PROVIDERS.filter((p) => p.kind === "chat")) {
      expect(p.defaultModel, `${p.id} default disagrees with ai.rs`).toBe(defaults[p.id]);
    }
  });

  it("does not claim opensubtitles — that is a different section", () => {
    expect(isAiProvider("opensubtitles")).toBe(false);
    expect(isAiProvider("anthropic")).toBe(true);
  });

  it("names an unknown provider as its id rather than rendering blank", () => {
    expect(providerName("some-future-provider")).toBe("some-future-provider");
    expect(providerName("anthropic")).toBe("Anthropic");
  });

  it("reports the model a key will actually be spent on", () => {
    expect(effectiveModel({ provider: "anthropic", model: "claude-opus-5" })).toBe("claude-opus-5");
    // Unset falls back to savi's default for the provider — a real answer, not blank.
    expect(effectiveModel({ provider: "anthropic", model: null })).toBe(
      findProvider("anthropic")!.defaultModel,
    );
    // Whitespace is not a choice.
    expect(effectiveModel({ provider: "openai", model: "   " })).toBe(
      findProvider("openai")!.defaultModel,
    );
    expect(effectiveModel({ provider: "who", model: null })).toBe("default");
  });

  it("offers a model box only where a model means something", () => {
    expect(acceptsModel("anthropic")).toBe(true);
    // DeepL translates; it never serves a completion, and the server 400s a
    // model on a non-chat provider.
    expect(acceptsModel("deepl")).toBe(false);
    expect(acceptsModel("opensubtitles")).toBe(false);
  });

  it("gives every provider somewhere to get a key", () => {
    for (const p of AI_PROVIDERS) {
      expect(p.keysUrl, `${p.id} has no keysUrl`).not.toBe("");
      expect(p.name, `${p.id} has no name`).not.toBe("");
    }
  });
});
