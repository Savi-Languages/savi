import { describe, expect, it } from "vitest";
import { cleanTitle, displayTitle, showOf } from "./episodeDisplay";

describe("showOf", () => {
  it("reads the id's folder component", () => {
    expect(showOf({ id: "Go Live Your Way/S01E15 whatever" })).toBe("Go Live Your Way");
  });

  it("is null for flat ids and the Unknown Show placeholder", () => {
    expect(showOf({ id: "ep1" })).toBeNull();
    expect(showOf({ id: "Unknown Show/Something" })).toBeNull();
  });
});

describe("cleanTitle", () => {
  it("strips the Netflix track-label + IMSC extension tail", () => {
    expect(cleanTitle("S01E15 Episode 15 - es - Spanish (Latin America) [CC].nfimsc")).toBe(
      "S01E15 Episode 15"
    );
  });

  it("strips a bare parenthesized language label with [CC]", () => {
    expect(cleanTitle("S02E03 The Heist (English) [CC]")).toBe("S02E03 The Heist");
  });

  it("leaves ordinary titles alone (dashes in real titles survive)", () => {
    expect(cleanTitle("Spider-Man - Into the Spider-Verse")).toBe(
      "Spider-Man - Into the Spider-Verse"
    );
  });

  it("falls back to the raw title when stripping would empty it", () => {
    expect(cleanTitle(" (English) [CC]")).toBe("(English) [CC]");
  });
});

describe("displayTitle", () => {
  it("prefers '<Show> SxxEyy' when both are known", () => {
    expect(
      displayTitle({
        id: "Go Live Your Way/S01E15 Episode 15 - es - Spanish (Latin America) [CC].nfimsc",
        title: "S01E15 Episode 15 - es - Spanish (Latin America) [CC].nfimsc",
      })
    ).toBe("Go Live Your Way S01E15");
  });

  it("joins show and a marker-less title with an em dash", () => {
    expect(
      displayTitle({ id: "The Unbroken Voice/Sangre por sangre", title: "Sangre por sangre" })
    ).toBe("The Unbroken Voice — Sangre por sangre");
  });

  it("avoids doubling the show when the title already starts with it", () => {
    expect(displayTitle({ id: "Dark/Dark", title: "Dark" })).toBe("Dark");
  });

  it("uses the cleaned title alone for flat/unknown-show ids", () => {
    expect(
      displayTitle({ id: "Unknown Show/Go.Live.Your.Way.S01E01", title: "Go.Live.Your.Way.S01E01.WEBRip" })
    ).toBe("Go.Live.Your.Way.S01E01.WEBRip");
  });
});
