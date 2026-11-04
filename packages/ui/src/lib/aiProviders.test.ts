import { describe, expect, it } from "vitest";
import {
  AI_PROVIDERS,
  acceptsModel,
  effectiveModel,
  findProvider,
  inPrecedenceOrder,
  isAiProvider,
  modelChoices,
  providerIds,
  providerName,
} from "./aiProviders";

describe("aiProviders", () => {
  it("mirrors savi-cloud's SEALED_PROVIDERS exactly", () => {
    // The ids are the join between an api_keys row and an ai.rs chain entry.
    // A typo stores a key the chain silently never looks at, so pin the set.
    expect(providerIds().sort()).toEqual(
      [
        "anthropic",
        "cerebras",
        "deepl",
        "gemini",
        "groq",
        "openai",
        "openrouter",
      ].sort(),
    );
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
    expect(
      effectiveModel({ provider: "anthropic", model: "claude-opus-5" }),
    ).toBe("claude-opus-5");
    // Unset falls back to savi's default for the provider — a real answer, not
    // blank.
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

  it("lists keys in the order the cloud spends them — newest first", () => {
    const keys = [
      { id: "old", createdAtMs: 100 },
      { id: "newest", createdAtMs: 300 },
      { id: "mid", createdAtMs: 200 },
    ];
    expect(inPrecedenceOrder(keys).map((k) => k.id)).toEqual([
      "newest",
      "mid",
      "old",
    ]);
    // Sorting, not reversing: the response order is oldest-first today but
    // that is the OpenSubtitles section's requirement, not a contract here.
    expect(
      keys.map((k) => k.id),
      "must not mutate its input",
    ).toEqual(["old", "newest", "mid"]);
  });

  it("gives every provider somewhere to get a key", () => {
    for (const p of AI_PROVIDERS) {
      expect(p.keysUrl, `${p.id} has no keysUrl`).not.toBe("");
      expect(p.name, `${p.id} has no name`).not.toBe("");
    }
  });
});

describe("modelChoices for the learning chain", () => {
  it(
    "leads with the strong default, " + "and still offers the everyday list",
    () => {
      const anthropic = AI_PROVIDERS.find((p) => p.id === "anthropic")!;
      const out = modelChoices(anthropic, undefined, "learning");
      expect(out[0]).toBe("claude-opus-5");
      expect(out).toContain(anthropic.defaultModel);
    },
  );
  it("only the strong chain's providers have a learning default", () => {
    expect(
      AI_PROVIDERS.filter((p) => p.learningModel)
        .map((p) => p.id)
        .sort(),
    ).toEqual(["anthropic", "gemini", "openrouter"]);
  });
});
