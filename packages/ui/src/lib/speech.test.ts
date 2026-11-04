import { describe, expect, it } from "vitest";
import { pickVoice, type VoiceLike } from "./speech";

// Only pickVoice is unit-tested: Node has no Web Speech, and the rest of the
// module is a thin, defensively-wrapped shim over it.
const v = (
  lang: string,
  name: string,
  localService = true,
  isDefault = false,
): VoiceLike => ({
  lang,
  name,
  localService,
  default: isDefault,
});

describe("pickVoice", () => {
  it("prefers an exact locale match", () => {
    const voices = [
      v("es-MX", "Paulina"),
      v("es-ES", "Mónica"),
      v("en-US", "Alex"),
    ];
    expect(pickVoice(voices, "es-ES")?.name).toBe("Mónica");
  });

  it("accepts a regional voice for a bare language tag", () => {
    // The app stores "es"; platforms almost never ship a generic "es" voice.
    // A Mexican accent beats silence.
    const voices = [v("en-US", "Alex"), v("es-MX", "Paulina")];
    expect(pickVoice(voices, "es")?.name).toBe("Paulina");
  });

  it("prefers a local voice over a network one, even at equal locale", () => {
    // The latency rule: a network voice can take hundreds of ms on first use,
    // and this fires the instant a card appears.
    const voices = [v("es-ES", "Cloud", false), v("es-ES", "Local", true)];
    expect(pickVoice(voices, "es-ES")?.name).toBe("Local");
  });

  it(
    "still takes an exact-locale network voice over a bare-language local " +
      "one",
    () => {
      const voices = [
        v("es-ES", "ExactNetwork", false),
        v("es-MX", "OtherLocal", true),
      ];
      expect(pickVoice(voices, "es-ES")?.name).toBe("ExactNetwork");
    },
  );

  it("breaks ties on the platform default", () => {
    const voices = [v("ja-JP", "Otoya"), v("ja-JP", "Kyoko", true, true)];
    expect(pickVoice(voices, "ja")?.name).toBe("Kyoko");
  });

  it(
    "returns null when nothing matches, so the caller falls back to " +
      "utterance.lang",
    () => {
      expect(pickVoice([v("en-US", "Alex")], "ja")).toBeNull();
      expect(pickVoice([], "es")).toBeNull();
    },
  );

  it("is robust to junk input", () => {
    expect(pickVoice([v("en-US", "Alex")], "")).toBeNull();
    expect(pickVoice([v("en-US", "Alex")], "   ")).toBeNull();
    // Underscore locales (some Linux/WebKitGTK builds) still match.
    expect(
      pickVoice([{ lang: "es_ES", name: "Linux", localService: true }], "es-ES")
        ?.name,
    ).toBe("Linux");
  });
});
