import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS } from "./difficulty";
import {
  DEFAULT_CHAT_SETTINGS,
  DEFAULT_NATIVE_LANGUAGE,
  parseChatSettings,
  parseNativeLanguage,
} from "./settings";
import { CHAT_CONSENT_VERSION, parseChatConsent } from "./chatConsent";

describe("parseChatSettings", () => {
  it("falls back to defaults for a missing blob", () => {
    expect(parseChatSettings(undefined)).toEqual(DEFAULT_CHAT_SETTINGS);
    expect(parseChatSettings(null)).toEqual(DEFAULT_CHAT_SETTINGS);
  });

  it("defaults to the gentler pitch on a first scene", () => {
    // Audio-only and target-language narration are the HARDER modes and should
    // be chosen, not defaulted into.
    expect(DEFAULT_CHAT_SETTINGS.narrationInTarget).toBe(false);
    expect(DEFAULT_CHAT_SETTINGS.npcTextWithAudio).toBe(true);
    expect(DEFAULT_CHAT_SETTINGS.speakByDefault).toBe(false);
  });

  it("keeps the learner's choices", () => {
    const out = parseChatSettings({
      narrationInTarget: true,
      npcTextWithAudio: false,
      speakByDefault: true,
      voiceOut: false,
      thresholds: { recall: 0.9, unknownRatio: 0.2, autoGloss: true },
    });
    expect(out.narrationInTarget).toBe(true);
    expect(out.npcTextWithAudio).toBe(false);
    expect(out.thresholds).toEqual({
      recall: 0.9,
      unknownRatio: 0.2,
      autoGloss: true,
    });
  });

  it("ignores a threshold of 0 or 1 rather than honouring it", () => {
    // 0 flags nothing and 1 flags everything, with no visible reason either
    // way — the same reasoning /v2/gloss applies to its own threshold.
    expect(
      parseChatSettings({ thresholds: { recall: 0 } }).thresholds.recall,
    ).toBe(DEFAULT_THRESHOLDS.recall);
    expect(
      parseChatSettings({ thresholds: { recall: 1 } }).thresholds.recall,
    ).toBe(DEFAULT_THRESHOLDS.recall);
    expect(
      parseChatSettings({ thresholds: { unknownRatio: 1.5 } }).thresholds
        .unknownRatio,
    ).toBe(DEFAULT_THRESHOLDS.unknownRatio);
  });

  it("survives junk of the wrong type", () => {
    expect(
      parseChatSettings({ narrationInTarget: "yes", thresholds: 7 }),
    ).toEqual(DEFAULT_CHAT_SETTINGS);
  });
});

describe("parseNativeLanguage", () => {
  it("defaults to English and trims", () => {
    expect(parseNativeLanguage(undefined)).toBe(DEFAULT_NATIVE_LANGUAGE);
    expect(parseNativeLanguage("  ")).toBe(DEFAULT_NATIVE_LANGUAGE);
    expect(parseNativeLanguage(" zh ")).toBe("zh");
    expect(parseNativeLanguage(7)).toBe(DEFAULT_NATIVE_LANGUAGE);
  });
});

describe("parseChatConsent", () => {
  it("accepts a record for the current disclosure", () => {
    expect(
      parseChatConsent({ acceptedAtMs: 5, version: CHAT_CONSENT_VERSION }),
    ).toEqual({
      acceptedAtMs: 5,
      version: CHAT_CONSENT_VERSION,
    });
  });

  it("rejects a record made against an OLDER disclosure", () => {
    // Not re-asking after a substantive change would make the record a lie.
    expect(
      parseChatConsent({ acceptedAtMs: 5, version: CHAT_CONSENT_VERSION - 1 }),
    ).toBeNull();
  });

  it("rejects malformed records", () => {
    expect(parseChatConsent(undefined)).toBeNull();
    expect(parseChatConsent({ version: CHAT_CONSENT_VERSION })).toBeNull();
    expect(
      parseChatConsent({ acceptedAtMs: "yesterday", version: 1 }),
    ).toBeNull();
  });
});

describe("the scene's own model", () => {
  it("is read per provider, trimmed, blanks dropped", () => {
    const s = parseChatSettings({
      model: { anthropic: " claude-sonnet-5 ", groq: "" },
    });
    expect(s.model).toEqual({ anthropic: "claude-sonnet-5" });
  });
  it("defaults to no choice — the everyday model serves", () => {
    expect(parseChatSettings({}).model).toEqual({});
    expect(parseChatSettings({ model: "nope" }).model).toEqual({});
  });
});
