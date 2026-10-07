import { describe, expect, it } from "vitest";
import { readAiModelSettings, readModelChoices, withModel } from "./aiSettings";
import {
  AI_PROVIDERS,
  modelChoices,
  reachableProviders,
  findProvider,
} from "./aiProviders";
import type { UserApiKey } from "./types";

const key = (provider: string): UserApiKey =>
  ({
    id: provider,
    provider,
    key: "••",
    masked: true,
    model: null,
  }) as UserApiKey;

describe("readModelChoices", () => {
  it("reads the provider→model map", () => {
    expect(readModelChoices({ model: { anthropic: "claude-opus-5" } })).toEqual(
      {
        anthropic: "claude-opus-5",
      },
    );
  });

  it("survives every shape a missing or half-written setting takes", () => {
    for (const bad of [
      undefined,
      null,
      {},
      { model: null },
      { model: "nope" },
      { model: { a: 3 } },
    ]) {
      expect(readModelChoices(bad)).toEqual({});
    }
    // Blank is not a choice.
    expect(readModelChoices({ model: { anthropic: "   " } })).toEqual({});
  });
});

describe("withModel", () => {
  it("leaves the other providers alone", () => {
    // The whole `ai` key is written back, so a partial write would silently
    // clear its siblings.
    const out = withModel({ openai: "gpt-4o" }, "anthropic", "claude-opus-5");
    expect(out).toEqual({ openai: "gpt-4o", anthropic: "claude-opus-5" });
  });

  it("clearing a choice removes it rather than storing an empty string", () => {
    expect(withModel({ a: "x", b: "y" }, "a", "")).toEqual({ b: "y" });
  });
});

describe("reachableProviders", () => {
  it("offers only providers the user holds a key for", () => {
    // Offering a model behind a provider with no key offers something that
    // cannot be spent, and the 502 would name a provider they never chose.
    const out = reachableProviders([key("anthropic"), key("opensubtitles")]);
    expect(out.map((p) => p.id)).toEqual(["anthropic"]);
  });

  it("never offers a translate-only provider a model", () => {
    expect(reachableProviders([key("deepl")])).toEqual([]);
  });
});

describe("modelChoices", () => {
  const anthropic = findProvider("anthropic")!;

  it("leads with the default and does not repeat it", () => {
    const out = modelChoices(anthropic, undefined);
    expect(out[0]).toBe(anthropic.defaultModel);
    expect(new Set(out).size).toBe(out.length);
  });

  it("keeps a model the user already chose, even if the list forgot it", () => {
    // Model ids rot. A dropdown that silently drops the id someone is using
    // would change their model by rendering.
    expect(modelChoices(anthropic, "claude-from-next-year")).toContain(
      "claude-from-next-year",
    );
  });
});

describe("a model id typed by hand", () => {
  it("survives into the dropdown once chosen", () => {
    // The catalogue is hand-kept and always behind. A model released this
    // week has to be reachable the day it ships, and stay selected after.
    const anthropic = findProvider("anthropic")!;
    const chosen = withModel({}, "anthropic", "claude-from-next-week");
    expect(chosen.anthropic).toBe("claude-from-next-week");
    expect(modelChoices(anthropic, chosen.anthropic)).toContain(
      "claude-from-next-week",
    );
  });

  it("is trimmed, and blank means no choice at all", () => {
    expect(withModel({}, "anthropic", "  gpt-5  ").anthropic).toBe("gpt-5");
    expect(withModel({ anthropic: "x" }, "anthropic", "   ")).toEqual({});
  });

  it("cannot be shadowed by the dropdown's own sentinel", () => {
    // The "Other" row carries a value that must never be mistaken for a
    // model. No real id contains a space.
    for (const p of AI_PROVIDERS) {
      for (const m of [p.defaultModel, ...p.models]) {
        expect(m, `${p.id}: ${m}`).not.toContain(" ");
      }
    }
  });
});

describe("readAiModelSettings", () => {
  it("reads both maps, and each is empty when absent", () => {
    expect(
      readAiModelSettings({
        model: { anthropic: "a" },
        learningModel: { anthropic: "b" },
      }),
    ).toEqual({
      model: { anthropic: "a" },
      learningModel: { anthropic: "b" },
    });
    expect(readAiModelSettings({ model: { anthropic: "a" } })).toEqual({
      model: { anthropic: "a" },
      learningModel: {},
    });
    expect(readAiModelSettings(undefined)).toEqual({
      model: {},
      learningModel: {},
    });
  });
});
