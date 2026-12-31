import { createRequire } from "node:module";

const requireUi = createRequire(
  new URL("../../packages/ui/package.json", import.meta.url),
);

function addsLevel(ts, node) {
  if (ts.isIfStatement(node)) return node.parent.elseStatement !== node;
  return (
    ts.isIterationStatement(node, false) ||
    ts.isSwitchStatement(node) ||
    ts.isTryStatement(node)
  );
}

function calleeName(call) {
  return call.expression.name?.text ?? call.expression.text;
}

function declaration(ts, node) {
  const parent = node.parent;
  const owner = ts.isClassLike(parent) ? parent.name?.text : undefined;
  if (node.name || ts.isConstructorDeclaration(node)) {
    const member = node.name?.getText() ?? "constructor";
    return { name: owner ? owner + "." + member : member, node };
  }

  // Keep the binding name for wrapped components and assigned callbacks.
  let binding = parent;
  while (
    ts.isParenthesizedExpression(binding) ||
    (ts.isCallExpression(binding) &&
      ["memo", "forwardRef"].includes(calleeName(binding)))
  )
    binding = binding.parent;
  if (ts.isJsxExpression(binding)) binding = binding.parent;
  if (binding.name?.text && binding.initializer)
    return { name: binding.name.text, node: binding };

  if (ts.isCallExpression(parent)) {
    const name = calleeName(parent);
    if (name) return { name: name + " callback", node };
  }
  return { name: "anonymous", node };
}

export function functionReview(file, text) {
  if (!/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file)) return [];
  // Skip parsing when neither threshold is possible, even on one line.
  if (
    text.split(/\r\n?|[\n\u2028\u2029]/, 40).length < 40 &&
    (text.match(/\b(?:if|for|while|do|switch|try)\b/g)?.length ?? 0) < 4
  )
    return [];

  const ts = requireUi("typescript");
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const line = (pos) => src.getLineAndCharacterOfPosition(pos).line + 1;
  const functions = [];

  function visit(node, enclosing, depth = 0) {
    if (ts.isFunctionLike(node) && node.body) {
      const label = declaration(ts, node);
      const name = enclosing ? enclosing.name + "." + label.name : label.name;
      const lines = line(node.body.end - 1) - line(node.body.getStart()) + 1;
      const fn = { name, line: line(label.node.getStart()), lines, depth: 0 };
      functions.push(fn);
      ts.forEachChild(node, (child) => visit(child, fn));
      return;
    }
    if (enclosing && addsLevel(ts, node)) {
      depth++;
      enclosing.depth = Math.max(enclosing.depth, depth);
    }
    ts.forEachChild(node, (child) => visit(child, enclosing, depth));
  }

  visit(src);
  return functions.filter((fn) => fn.lines >= 40 || fn.depth > 3);
}
