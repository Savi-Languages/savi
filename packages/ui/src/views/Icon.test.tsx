// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import Icon, { ICON_NAMES } from "./Icon";

afterEach(cleanup);

it("renders every named icon as one aria-hidden SVG on the 24-grid", () => {
  for (const name of ICON_NAMES) {
    const { container, unmount } = render(<Icon name={name} />);
    const svgs = container.querySelectorAll("svg");
    expect(svgs.length, name).toBe(1);
    const svg = svgs[0];
    expect(svg.getAttribute("aria-hidden"), name).toBe("true");
    expect(svg.getAttribute("viewBox"), name).toBe("0 0 24 24");
    expect(svg.getAttribute("width"), name).toBe("20");
    unmount();
  }
});

it("sizes and classes from props", () => {
  const { container } = render(
    <Icon name="check" size={14} className="text-accent" />,
  );
  const svg = container.querySelector("svg")!;
  expect(svg.getAttribute("width")).toBe("14");
  expect(svg.getAttribute("height")).toBe("14");
  expect(svg.getAttribute("class")).toContain("text-accent");
});

// Emoji and emoji-presentation symbols (☁ ⚠ ▶ ⏮ …) render with a different
// font on each of the three webviews we ship on — a glyph that reads as an
// icon on one is a coloured blob on another. Icons are inline SVG (`Icon`),
// so no UI source may carry one in rendered text. Arrows and chevrons used as
// punctuation (← → ▾ ›) are text glyphs and stay.
const EMOJI_PRONE = new RegExp(
  "[" +
    "\\u{1F000}-\\u{1FAFF}\\u{2600}-\\u{27BF}\\u{2B00}-\\u{2BFF}" +
    "\\u{23E9}-\\u{23FA}\\u{25B6}\\u{25C0}\\u{2934}\\u{2935}" +
    "\\u{2B05}-\\u{2B07}\\u{29C9}\\u{2601}" +
    "]",
  "u",
);

it("no UI source renders an emoji-prone glyph", () => {
  // The check only needs text. Eager raw imports make Vitest transform and
  // fetch the entire UI tree before it can even collect this suite.
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (file) => /\.tsx?$/.test(file) && !/\.(test|spec)\./.test(file),
  );
  const offenders: string[] = [];
  expect(files).toContain(join("views", "Icon.tsx"));
  expect(files.length).toBeGreaterThan(50);
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    // Comments may describe glyphs; rendered text may not carry them. Block
    // comments are blanked line-for-line so the reported line numbers hold.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, (c) =>
      c.replace(/[^\n]/g, " "),
    );
    code.split("\n").forEach((line, i) => {
      if (EMOJI_PRONE.test(line.replace(/\/\/.*$/, ""))) {
        offenders.push(`${file}:${i + 1}: ${source.split("\n")[i].trim()}`);
      }
    });
  }
  expect(offenders).toEqual([]);
});
