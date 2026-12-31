import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";
import { cycleCheck } from "./import-cycles.mjs";
import { widgetCheck } from "./widget-ownership.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ts = createRequire(
  new URL("../../packages/ui/package.json", import.meta.url),
)("typescript");
const read = (file) => readFileSync(posix.join(root, file), "utf8");

const adapters = new Set([
  "apps/web/src/posthog.ts",
  "apps/mobile/src/analytics.ts",
  "apps/desktop/src/posthog.ts",
]);
const forbiddenPackages = [
  "electron",
  "powersync",
  "@powersync",
  "electric-sql",
  "@electric-sql",
  "automerge",
  "@automerge",
  "yjs",
];
export function forbidden(file, spec) {
  if (
    forbiddenPackages.some((dep) => spec === dep || spec.startsWith(dep + "/"))
  )
    return true;
  if (
    /^posthog-js(\/|$)/.test(spec) &&
    !file.endsWith("package.json") &&
    !adapters.has(file)
  )
    return true;
  const [area, owner] = file.split("/");
  const target = spec.startsWith(".")
    ? posix.join(posix.dirname(file), spec)
    : spec.replace(/^\/+/, "");
  if (
    file === "apps/mobile/src/qaReading.ts" &&
    target === "apps/web/qa/reading"
  )
    return false;
  if (target.startsWith("apps/")) {
    return area !== "apps" || target.split("/")[1] !== owner;
  }
  if (/^@savi\/(mobile|desktop|web)(\/|$)/.test(target))
    return area !== "apps" || target.split("/")[1] !== owner;
  if (/^@tauri-apps\//.test(target))
    return area !== "apps" || owner !== "desktop";
  if (/^@capacitor\//.test(target))
    return area !== "apps" || owner !== "mobile";
  return (
    area === "packages" &&
    owner === "shared" &&
    /^(packages\/ui|@savi\/ui|@ui|react|react-dom)(\/|$)/.test(target)
  );
}

function moduleSpecifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier;
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference)
  )
    return node.moduleReference.expression;
  if (ts.isImportTypeNode(node)) return node.argument.literal;
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  )
    return node.arguments[0];
}

export function imports(file, text, widgets, cycles) {
  const issues = [];
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const checkWidget = widgets?.forFile(src, issues);
  const dependency = cycles?.forFile(src);
  function visit(node) {
    checkWidget?.(node);
    const arg = moduleSpecifier(node);
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(src) === "posthog.capture" &&
      !adapters.has(file) &&
      file !== "apps/desktop/src/App.tsx"
    )
      issues.push(file + ": use the shared analytics adapter");
    if (arg && ts.isStringLiteralLike(arg)) {
      dependency?.(node, arg.text);
      if (forbidden(file, arg.text)) {
        const { line } = src.getLineAndCharacterOfPosition(arg.getStart(src));
        issues.push(`${file}:${line + 1}: forbidden import ${arg.text}`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(src);
  return issues;
}

export function crateIssues(packages) {
  const issues = [];
  for (const { name, dependencies } of packages) {
    if (!/^savi-(core|study|daemon|cloud)$/.test(name)) continue;
    for (const { name: dep } of dependencies) {
      if (
        /^(tauri($|-)|savi$|savi-(cloud|daemon)$)/.test(dep) ||
        (name === "savi-core" && dep === "savi-study")
      )
        issues.push(name + " must not depend on " + dep);
    }
  }
  return issues;
}

function* workspaceSources(opts) {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "package.json",
      "packages/*/src/*",
      "apps/*/src/*",
      ":(glob)packages/*/package.json",
      ":(glob)apps/*/package.json",
    ],
    opts,
  ).split("\0");
  for (const file of files) {
    if (
      file !== "package.json" &&
      !/^(apps|packages)\/[^/]+\/(src\/.*\.[cm]?[jt]sx?|package\.json)$/.test(
        file,
      )
    )
      continue;
    try {
      yield [file, read(file)];
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
  }
}

function packageIssues(file, pkg) {
  return Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.optionalDependencies,
    ...pkg.peerDependencies,
  })
    .filter((spec) => forbidden(file, spec))
    .map((spec) => file + ": forbidden dependency " + spec);
}

export function scan() {
  const opts = { cwd: root, windowsHide: true, encoding: "utf8" };
  const { packages } = JSON.parse(
    execFileSync(
      "cargo",
      ["metadata", "--no-deps", "--format-version=1", "--locked", "--offline"],
      opts,
    ),
  );
  const issues = crateIssues(packages);
  const widgets = widgetCheck(ts);
  const cycles = cycleCheck(ts);
  let checked = 0;
  for (const [file, text] of workspaceSources(opts)) {
    if (file.endsWith(".json")) {
      const pkg = JSON.parse(text);
      cycles.workspace(file, pkg);
      issues.push(...packageIssues(file, pkg));
    } else {
      checked++;
      issues.push(...imports(file, text, widgets, cycles));
    }
  }
  if (!checked) throw Error("No workspace source files found");
  issues.push(...widgets.missing(), ...cycles.issues());
  console.log("Checked", checked, "JS/TS files and", packages.length, "crates");
  return issues;
}

if (isMain(import.meta.url)) {
  const issues = scan();
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  }
}
