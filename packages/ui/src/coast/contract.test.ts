import { expect, it } from "vitest";
import ts from "typescript";
import { minimumContrast, type ContrastRole } from "./contrast";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The boundary is the primitive directory. Feature views can still own I/O.
// Keep these checks in the ordinary UI suite so no agent setup is required.
// Read source directly. Vitest can stub stylesheets even for raw imports.
const folder = fileURLToPath(new URL(".", import.meta.url));
const read = (name: string) => readFileSync(join(folder, name), "utf8");
const tokens = read("tokens.css");
const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.(tsx?|css)$/.test(name))
  .filter((name) => !name.includes(".test.") && name !== "tokens.css");
const roles = new Set(tokens.match(/--coast-[\w-]+/g));
const rawColor = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|color)\(/i;

function problems(path: string, text: string): string[] {
  const errors: string[] = [];
  function issue(at: number, message: string) {
    const line = text.slice(0, at).split("\n").length;
    errors.push(`${path}:${line} ${message}`);
  }
  const palette = "Use a semantic color from coast/tokens.css.";
  if (path.endsWith(".css")) {
    const css = text.replace(/\/\*[\s\S]*?\*\//g, (s) =>
      s.replace(/[^\n]/g, " "),
    );
    for (const m of css.matchAll(/[^{};]+:[^{};]+(?=[;}])/g)) {
      if (rawColor.test(m[0]) || /^\s*--coast-/.test(m[0])) {
        issue(m.index, palette);
      }
    }
    for (const ref of css.matchAll(/var\(\s*(--coast-[\w-]+)/g)) {
      if (!roles.has(ref[1])) {
        issue(ref.index, "Unknown token " + ref[1]);
      }
    }
    return errors;
  }
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      if (spec && ts.isStringLiteral(spec)) {
        const name = spec.text;
        if (
          name !== "react" &&
          (!name.startsWith("./") || name.split("/").includes(".."))
        ) {
          issue(
            node.getStart(file),
            "Pass data and callbacks from the feature view. Found " + name,
          );
        }
      }
    }
    if (ts.isStringLiteralLike(node) && rawColor.test(node.text)) {
      issue(node.getStart(file), palette);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return errors;
}

it("checks every Coast primitive for palette and import drift", () => {
  expect(files).toContain("ChoiceGroup.tsx");
  expect(files).toContain("choice.css");
  const errors = files.flatMap((name) => problems(name, read(name)));
  expect(errors).toEqual([]);
});

it("rejects a copied style, a mistyped role and a feature dependency", () => {
  const css = ".x { color: #1355e5; background: var(--coast-wrong); }";
  expect(problems("test.css", css)).toHaveLength(2);
  expect(problems("test.tsx", 'import "../lib/navigation";')).toHaveLength(1);
  expect(problems("test.tsx", 'const a = <i color="#123456"/>;')).toHaveLength(
    1,
  );
  expect(problems("test.css", "i { color: var(--coast-ink); }")).toEqual([]);
});

function luminance(hex: string) {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

it.each(["light", "dark"])("keeps %s text and focus legible", (mode) => {
  const block = tokens.split(`[data-coast="${mode}"]`)[1].split("}")[0];
  const colors = new Map(
    [...block.matchAll(/--coast-([\w-]+):\s*#([\da-f]{6});/gi)].map(
      ([, name, hex]) => [name, luminance(hex) + 0.05],
    ),
  );
  function pair(a: string, b: string, role: ContrastRole = "text") {
    const ratio = colors.get(a)! / colors.get(b)!;
    expect(Math.max(ratio, 1 / ratio), a + " on " + b).toBeGreaterThanOrEqual(
      minimumContrast[role],
    );
  }
  if (mode === "dark") {
    expect(block).toContain("--coast-canvas: #091524;");
  }
  expect(tokens).toContain("--coast-link: var(--coast-focus);");
  pair("on-accent", "accent");
  pair("inverse", "speaking", "study");
  pair("inverse", "warning");
  pair("inverse", "focus");
  pair("on-accent", "switch", "control");
  pair("on-accent", "switch-active", "control");
  for (const surface of ["canvas", "soft", "surface", "wash"]) {
    pair("ink", surface, "study");
    pair("study-blue", surface, "study");
    pair("study-amber", surface, "study");
    pair("study-slate", surface, "study");
    pair("muted", surface, "secondary");
    pair("switch", surface, "control");
    pair("switch-active", surface, "control");
    pair("danger", surface);
    pair("success", surface);
    pair("warning", surface);
    pair("focus", surface);
  }
});

it.each(["light", "dark"])("keeps the %s Studio palette in sync", (mode) => {
  const app = tokens.split(`[data-coast="${mode}"]`)[1].split("}")[0];
  const selector =
    mode === "light"
      ? "[data-coast-studio] {"
      : '[data-coast-studio][data-theme="dark"]';
  const studio = tokens.split(selector)[1].split("}")[0];
  function value(block: string, role: string) {
    const hex = block.split("--coast-" + role + ": #")[1].split(";")[0];
    return hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
  }
  for (const [local, shared] of Object.entries({
    bg: "canvas",
    surface: "surface",
    soft: "soft",
    wash: "wash",
    ink: "ink",
    muted: "muted",
    sea: "focus",
    bright: "accent",
  })) {
    expect(value(studio, "studio-" + local), local).toBe(value(app, shared));
  }
});
