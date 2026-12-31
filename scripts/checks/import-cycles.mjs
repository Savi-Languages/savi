import { posix } from "node:path";
import { cycleEdges } from "./import-cycle-baseline.mjs";

const verbatim = (file) => file.startsWith("apps/web/");

function collect(ts, source, node, spec) {
  if (ts.isImportTypeNode(node) || node.isTypeOnly) return;
  if (ts.isCallExpression(node) && !ts.isIdentifier(node.expression)) return;
  const clause = node.importClause;
  if (clause?.isTypeOnly) return;
  const bindings = clause?.namedBindings ?? node.exportClause;
  // With verbatimModuleSyntax, inline types still leave a runtime
  // dependency such as import {} from "./b". Whole type clauses vanish.
  if (
    !verbatim(source.file) &&
    !clause?.name &&
    bindings?.elements?.length &&
    bindings.elements.every((part) => part.isTypeOnly)
  )
    return;
  if (clause && /\.([cm]?ts|tsx)$/.test(source.file)) {
    source.bindings.add(spec);
  } else {
    source.required.add(spec);
  }
}

// Some workspaces use ordinary imports for types. Only ask the TS emitter
// about files on possible cycles, keeping full type-checking out of lint.
function emittedImports(ts, { file, text }) {
  const imports = new Set();
  function inspect(output) {
    for (const statement of output.statements) {
      if (ts.isImportDeclaration(statement))
        imports.add(statement.moduleSpecifier.text);
    }
    return output;
  }
  ts.transpileModule(text, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.Preserve,
      verbatimModuleSyntax: verbatim(file),
    },
    transformers: { after: [() => inspect] },
  });
  return imports;
}

function localPath(file, spec, aliases) {
  if (spec.startsWith(".")) return spec;
  if (file.startsWith("apps/extension/") && /^[@~]\//.test(spec))
    return "/apps/extension/src/" + spec.slice(2);
  if (/^apps\/(web|mobile)\//.test(file) && spec.startsWith("@ui/"))
    return "/packages/ui/src/" + spec.slice(4);
  return aliases.get(spec);
}

// Resolve against the scanned source tree, independent of node_modules,
// generated WXT configs and the checkout's absolute path.
function resolver(ts, sources, aliases) {
  const host = {
    fileExists: (path) => sources.has(path.slice(1)),
    readFile: () => undefined,
  };
  const options = { moduleResolution: ts.ModuleResolutionKind.Bundler };
  return (file, specs) => {
    const edges = new Set();
    for (const spec of specs) {
      const path = localPath(file, spec, aliases);
      if (!path) continue;
      const result = ts.resolveModuleName(path, "/" + file, options, host);
      const target = result.resolvedModule?.resolvedFileName;
      if (target) edges.add(target.slice(1));
    }
    return edges;
  };
}

// A dependency lies on a cycle exactly when its target can reach its
// importer. Keep a shortest return path for actionable diagnostics.
function returnPath(graph, target, importer) {
  const parents = new Map([[target, null]]);
  for (const file of parents.keys()) {
    if (file === importer) {
      const path = [];
      for (let at = file; at; at = parents.get(at)) path.push(at);
      return path.reverse();
    }
    for (const next of graph.get(file)) {
      if (!parents.has(next)) parents.set(next, file);
    }
  }
}

function* cycles(graph) {
  for (const [file, edges] of graph) {
    for (const next of edges) {
      const path = returnPath(graph, next, file);
      if (path) yield [file, ...path];
    }
  }
}

function report(graph, baseline) {
  const stale = new Set(baseline.map((pair) => pair.join(" -> ")));
  const seen = new Set();
  const issues = [];
  for (const path of cycles(graph)) {
    const key = path[0] + " -> " + path[1];
    if (stale.delete(key) || seen.has(key)) continue;
    issues.push("Circular import: " + path.join(" -> "));
    for (let i = 1; i < path.length; i++)
      seen.add(path[i - 1] + " -> " + path[i]);
  }
  for (const key of stale)
    issues.push("Remove resolved circular import from baseline: " + key);
  return issues;
}

export function cycleCheck(ts, baseline = cycleEdges()) {
  const aliases = new Map();
  const sources = new Map();
  const resolve = resolver(ts, sources, aliases);
  return {
    workspace(file, pkg) {
      for (const [key, value] of Object.entries(pkg.exports ?? {})) {
        if (typeof value !== "string") continue;
        const spec = pkg.name + key.slice(1);
        aliases.set(spec, posix.join("/", posix.dirname(file), value));
      }
    },
    forFile(src) {
      if (src.isDeclarationFile) return;
      const source = {
        file: src.fileName,
        text: src.text,
        bindings: new Set(),
        required: new Set(),
      };
      sources.set(src.fileName, source);
      return (node, spec) => collect(ts, source, node, spec);
    },
    issues() {
      const graph = new Map();
      for (const [file, { required, bindings }] of sources)
        graph.set(file, resolve(file, [...required, ...bindings]));
      const candidates = new Set(Array.from(cycles(graph), ([file]) => file));
      for (const file of candidates) {
        const source = sources.get(file);
        if (!source.bindings.size) continue;
        const emitted = emittedImports(ts, source);
        graph.set(file, resolve(file, [...source.required, ...emitted]));
      }
      return report(graph, baseline);
    },
  };
}
