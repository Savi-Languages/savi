import { describe, expect, it } from "vitest";
import { isWindows, languageName } from "./MissingVoiceNotice";

describe("languageName", () => {
  it("names the language a learner would recognise", () => {
    expect(languageName("es")).toBe("Spanish");
    expect(languageName("ja")).toBe("Japanese");
  });

  it("takes a regional tag too — the setting may carry one", () => {
    expect(languageName("es-MX")).toMatch(/Spanish/);
  });

  it(
    "falls back to the tag rather than " + "throwing on something unrecognised",
    () => {
      // Intl.DisplayNames throws on a malformed tag; the notice must still
      // render.
      expect(languageName("!!not-a-tag!!")).toBe("!!not-a-tag!!");
    },
  );

  it("says something sensible when no language is set at all", () => {
    expect(languageName("")).toBe("this language");
    expect(languageName("   ")).toBe("this language");
  });
});

describe("isWindows", () => {
  it("offers the ms-settings shortcut only where it can work", () => {
    expect(isWindows("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(true);
    // WebView2 on Arm still says Windows.
    expect(isWindows("Mozilla/5.0 (Windows NT 10.0; ARM64) Edge/1")).toBe(true);
    expect(isWindows("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(
      false,
    );
    expect(isWindows("Mozilla/5.0 (X11; Linux x86_64)")).toBe(false);
  });

  it("does not blow up when there is no user agent to read", () => {
    expect(isWindows("")).toBe(false);
  });
});
