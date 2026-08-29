// @vitest-environment jsdom
//
// SV-48: `SimulationExplainer` was entirely TV-worded ("season", "show",
// "episode by episode") and rendered unchanged on the Movies tab, from a
// button shared with Shows. Nothing asserted on its text, which is how that
// survived. This pins the movie wording and, symmetrically, that the TV
// wording didn't drift while media-type-branching the copy.
//
// Reads the whole rendered container's textContent rather than `getByText`:
// the explainer's sentences interleave plain text with inline <span>s, so a
// regex against a substring matches both the wrapping <p> and its ancestor
// <section> and getByText throws on the ambiguity. Whole-container text
// avoids the node-matching question entirely.

import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SimulationExplainer } from "./MediaPage";

afterEach(() => {
  cleanup();
});

describe("SimulationExplainer", () => {
  it("uses film wording on the Movies tab, with no leftover TV nouns", () => {
    const { container } = render(createElement(SimulationExplainer, { mediaType: "movie" }));
    const content = container.textContent ?? "";
    expect(content).toMatch(/what would this film actually teach me/);
    expect(content).toMatch(/scene by scene/);
    expect(content).toMatch(/words the film taught you/);
    expect(content).toMatch(/a film talks faster/);
    expect(content).toMatch(/new words the film would put/);
    expect(content).toMatch(/a film needs an API key/);
    // None of the TV-specific nouns should leak through.
    expect(content).not.toMatch(/season/i);
    expect(content).not.toMatch(/\bshow\b/i);
    expect(content).not.toMatch(/episode by episode/);
    expect(content).not.toMatch(/\bepisodes\b/i);
  });

  it("keeps the original TV wording on the Shows tab", () => {
    const { container } = render(createElement(SimulationExplainer, { mediaType: "tv" }));
    const content = container.textContent ?? "";
    expect(content).toMatch(/what would this season actually teach me/);
    expect(content).toMatch(/fetches the season's real subtitles/);
    expect(content).toMatch(/episode by episode/);
    expect(content).toMatch(/words the show taught you/);
    expect(content).toMatch(/a season talks faster/);
    expect(content).toMatch(/new words the show would put/);
    expect(content).toMatch(/a season needs an API key/);
    expect(content).toMatch(/episodes it does not carry/);
    expect(content).not.toMatch(/\bfilm\b/i);
  });
});
