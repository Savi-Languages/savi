import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsers as styles } from "prettier/plugins/postcss";
import { parsers as code } from "prettier/plugins/typescript";
import { isMain } from "./is-main.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const kit = "packages/ui/src/coast/";
const palette = kit + "tokens.css";
const marker = /coast-|data-coast|\/coast\b/;
const paint = /^(?:.*color|background|fill|stroke|box-shadow|text-shadow)$/;
const literal =
  /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|hwb|lab|lch|color)\(/i;
const neutral = /^(none|inherit|currentColor|transparent|initial|unset)$/i;
const visual = /color|background|shadow|border|outline|font|^--coast-/i;
const effects = /animation|transition|transform|scale|rotate|translate/i;
const preference = /\(prefers-reduced-motion:\s*no-preference\)/i;

const hosts = /^(packages\/ui|apps\/(web|desktop|mobile))\/src\//;
const fillAsInk = /var\(\s*--coast-accent\s*[,)]/;
const utilityColor =
  /\btext-(?:white\b|black\b|[a-z]+-\d{2,3}\b|\[(?:#|rgb|hsl|oklch|red\]))/;
const fadedText =
  /\btext-(?!(?:xs|sm|base|lg|\d?xl)\/)[\w-]+\/(?:\d{1,2}\b|\[)/;
const fadedBlock = /(?:^|[\s:])(?<!disabled:)opacity-[1-9]\d?\b/;
const textRule = "Keep text opaque and use a semantic foreground token";

function dimmed(selector, value) {
  if (!/^(?:0?\.\d+|[1-9]\d?%)$/.test(value)) return false;
  const decorative = /(?:^|\s)(?:svg|img|from|to|\d+%)$/;
  const disabled = /:disabled|\[aria-disabled=["']?true/;
  return !selector.split(",").every((part) => {
    return disabled.test(part) || decorative.test(part.trim());
  });
}

async function css(file, text, report, tokens) {
  const ast = await styles.css.parse(text, { filepath: file });
  function visit(node, active, motion, interactive) {
    let selector = "";
    if (node.type === "css-rule") {
      const start = node.source.start.offset;
      selector = text.slice(start, text.indexOf("{", start));
      active ||= /\.coast-|\[data-coast\b/.test(selector);
      interactive ||= /:(hover|active|focus)/.test(selector);
    }
    if (node.name === "media") {
      const queries = node.params?.nodes ?? [];
      motion ||=
        queries.length > 0 &&
        queries.every(
          (q) => preference.test(q.value) && !/\bnot\b/i.test(q.value),
        );
    }
    // Check explicit pairs in either declaration order. A fill alone
    // can be a graphic or inherit its text color from another selector.
    const accentFill = node.nodes?.some(
      (decl) =>
        /^(background|background-color)$/.test(decl.prop) &&
        /^var\(\s*--coast-accent\s*\)$/.test(decl.value?.text),
    );
    for (const child of node.nodes ?? []) {
      if (child.type !== "css-decl") {
        visit(child, active, motion, interactive);
        continue;
      }
      const { prop, source, value } = child;
      const warn = (msg) => report(source.start.line, msg);
      if (prop.startsWith("--coast-") && file !== palette) {
        warn("Define --coast-* only in " + palette);
        continue;
      }
      const v = value.text ?? "";
      for (const [, name] of v.matchAll(/var\(\s*(--coast-[\w-]+)/g)) {
        if (tokens && !tokens.has(name)) warn("Unknown Coast token " + name);
      }
      if (prop === "opacity" && dimmed(selector, v)) warn(textRule);
      if (
        accentFill &&
        prop === "color" &&
        !/^var\(\s*--coast-on-accent\s*\)$/.test(v)
      ) {
        warn("Use --coast-on-accent on --coast-accent fills");
      }
      if (
        prop === "color" &&
        !neutral.test(v) &&
        (!v.startsWith("var(") || fillAsInk.test(v) || literal.test(v))
      ) {
        warn(textRule);
        continue;
      }
      if (!active && !/var\(\s*--coast-/.test(v)) continue;
      if (prop.startsWith("--") && file === palette) continue;
      if (
        (paint.test(prop) && !neutral.test(v) && !/var\(\s*--coast-/.test(v)) ||
        (literal.test(v) && !/^(content|background-image)$/.test(prop))
      ) {
        warn("Use a shared Coast color token for " + prop);
      }
      if (
        /^outline(?:-width|-style)?$/.test(prop) &&
        /^(?:none|0(?:px|rem|em)?|hidden)(?:\s|$)/i.test(v)
      ) {
        warn("Keep keyboard focus visible");
      }
      if (
        !motion &&
        !neutral.test(v) &&
        (prop === "animation" ||
          prop === "animation-name" ||
          (prop === "scroll-behavior" && v === "smooth") ||
          (interactive && /^(transform|scale|translate|rotate)$/.test(prop)) ||
          (prop === "transition" &&
            /\b(all|transform|scale|translate|rotate)\b/.test(v)))
      ) {
        warn("Gate motion with prefers-reduced-motion: no-preference");
      }
    }
  }
  visit(ast, file.startsWith(kit), false, false);
}

async function jsx(file, text, report) {
  const ast = await code.typescript.parse(text, { filepath: file });
  const components = new Set();
  for (const item of ast.body) {
    if (
      item.type === "ImportDeclaration" &&
      /\/coast(?:\/|$)/.test(item.source.value)
    ) {
      for (const spec of item.specifiers) components.add(spec.local.name);
    }
  }
  const raw = (node) => text.slice(...node.range);
  function visit(node, active) {
    // Include class strings in maps, template literals and shared constants.
    const value =
      node.type === "TemplateElement" ? node.value.cooked : node.value;
    if (
      (node.type === "Literal" || node.type === "TemplateElement") &&
      typeof value === "string" &&
      (utilityColor.test(value) ||
        fadedText.test(value) ||
        fadedBlock.test(value) ||
        (value.includes("text-[") && fillAsInk.test(value)))
    ) {
      report(node.loc.start.line, textRule);
    }
    if (node?.type === "JSXElement") {
      const tag = node.openingElement;
      const name = raw(tag.name);
      const attrs = new Map(tag.attributes.map((a) => [a.name?.name, a]));
      const theme = attrs.get("data-coast");
      const cls = attrs.get("className");
      const style = attrs.get("style");
      active ||=
        !!theme ||
        components.has(name.split(".")[0]) ||
        (!!cls && marker.test(raw(cls))) ||
        (!!style && marker.test(raw(style)));
      const warn = (msg) => report(tag.loc.start.line, msg);
      if (style) {
        const props = style.value?.expression?.properties ?? [];
        for (const prop of props) {
          const key = prop.key?.name ?? prop.key?.value;
          const value = prop.value?.value;
          if (key === "opacity" && value > 0 && value < 1) warn(textRule);
          if (key !== "color") continue;
          if (
            !active &&
            typeof value === "string" &&
            !neutral.test(value) &&
            (!value.startsWith("var(") || fillAsInk.test(value))
          ) {
            warn(textRule);
          }
        }
      }
      if (active) {
        if (
          theme &&
          (!theme.value ||
            (theme.value.type === "Literal" &&
              !["light", "dark"].includes(theme.value.value)))
        ) {
          warn("Use light or dark for data-coast");
        }
        if (
          attrs.has("onClick") &&
          /^(div|span|li|p|section|article|svg)$/.test(name)
        ) {
          warn("Use a native button or link for a clickable " + name);
        }
        for (const attr of ["fill", "stroke", "color"]) {
          const value = attrs.get(attr)?.value;
          const expr =
            value?.type === "JSXExpressionContainer" ? value.expression : value;
          const color =
            expr?.type === "TemplateLiteral" && !expr.expressions.length
              ? expr.quasis[0].value.cooked
              : expr?.value;
          if (
            typeof color === "string" &&
            !neutral.test(color) &&
            !color.startsWith("var(--coast-")
          ) {
            warn("Use currentColor or a Coast token for " + attr);
          }
        }
        if (style) {
          const expr = style.value?.expression;
          if (
            expr?.type !== "ObjectExpression" ||
            expr.properties.some(
              (p) =>
                p.computed ||
                !p.key ||
                visual.test(p.key.name ?? p.key.value) ||
                effects.test(p.key.name ?? p.key.value),
            )
          ) {
            warn("Move visual style into shared Coast CSS");
          }
        }
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const el of child) if (el?.type) visit(el, active);
      } else if (child?.type) visit(child, active);
    }
  }
  for (const node of ast.body) visit(node, file.startsWith(kit));
}

export async function lint(file, text, tokens) {
  const issues = [];
  const report = (line, msg) => issues.push(file + ":" + line + ": " + msg);
  if (file.endsWith(".css")) await css(file, text, report, tokens);
  else await jsx(file, text, report);
  return issues;
}

function paths() {
  return execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps/*/src/*",
      "packages/*/src/*",
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  ).split("\0");
}

export async function scan(
  files = paths(),
  read = (p) => readFileSync(join(root, p), "utf8"),
) {
  const issues = [];
  let checked = 0;
  let usesCoast = false;
  const tokens = new Set();
  if (files.includes(palette)) {
    const ast = await styles.css.parse(read(palette), { filepath: palette });
    function collect(node) {
      if (node.type === "css-decl") tokens.add(node.prop);
      for (const child of node.nodes ?? []) collect(child);
    }
    collect(ast);
  }
  for (const file of files) {
    if (
      !/^(apps|packages)\/[^/]+\/src\/.*\.(css|[jt]sx)$/.test(file) ||
      /\.(test|spec)\.[jt]sx$/.test(file)
    )
      continue;
    let text;
    try {
      text = read(file);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    const coast = file.startsWith(kit) || marker.test(text);
    if (!coast && !hosts.test(file)) continue;
    usesCoast ||= coast;
    checked++;
    issues.push(...(await lint(file, text, tokens)));
  }
  if (usesCoast && ![...tokens].some((name) => name.startsWith("--coast-"))) {
    issues.push(palette + ": Missing shared Coast palette");
  }
  return { checked, issues };
}

if (isMain(import.meta.url)) {
  const { checked, issues } = await scan();
  console.log("Soak UI source files checked: " + checked);
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  }
}
