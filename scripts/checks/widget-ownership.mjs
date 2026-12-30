// Only reserve names and markup that identify a specific shared control.
// Composition, re-exports, selectors, and test fixtures are legitimate uses.
const ui = "packages/ui/src/";
const extension = "apps/extension/src/";
const controls = extension + "ui/components/";

const widgets = [
  ["KanjiCard", ["coast-kanji-card", "coast-kanji-tile"]],
  ["KanjiBreakdown", ["coast-kanji-list"]],
  ["KanjiSection", ["coast-kanji-grid"], "views/KanjiBreakdown"],
  ["ChoiceGroup", ["coast-choice"], "coast/ChoiceGroup"],
  ["PreferenceSwitch"],
  ["SwitchButton"],
  ["ReviewDetailsSheet"],
  ["ReviewCardDetails"],
  ["ReadListenPage", ["reading-reader", "reading-reader-head"]],
  ["ReaderHeading", [], "views/ReadListenPage"],
  ["ReaderPaper", ["reading-paper"], "views/ReadListenPage"],
  ["Passage", ["reading-passage"], "views/ReadListenPage"],
  ["PassageSteps", [], "views/ReadListenPage"],
  ["Listening", ["book-listen"], "views/ReadListenPage"],
  [
    "ReaderTransport",
    ["reader-transport", "reader-timeline"],
    "views/ReadListenPage",
  ],
];
const owners = new Map();
const classes = new Map();
for (const [name, tokens = [], path = "views/" + name] of widgets) {
  owners.set(name, ui + path + ".tsx");
  for (const token of tokens) classes.set(token, name);
}
for (const name of [
  "SettingsSwitch",
  "SettingsNumberField",
  "SubtitleTrackSelector",
])
  owners.set(name, controls + name + ".tsx");

// Wrapping an inline implementation is different from loading an owner.
function isImplementation(ts, value) {
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return true;
  if (!ts.isCallExpression(value)) return false;
  const callee = value.expression;
  const name = ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : callee.text;
  const [render] = value.arguments;
  return (
    (name === "memo" || name === "forwardRef") &&
    render &&
    isImplementation(ts, render)
  );
}

function declaredName(ts, node) {
  if (ts.isFunctionDeclaration(node) && node.body) return node.name?.text;
  if (ts.isClassDeclaration(node)) return node.name?.text;
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    isImplementation(ts, node.initializer)
  )
    return node.name.text;
}

// Inspect exact tokens, including the arrays used to compose Coast classes.
function classOwners(ts, value) {
  const found = new Set();
  function collect(text) {
    for (const token of text.split(/\s+/))
      if (classes.has(token)) found.add(classes.get(token));
  }
  function visit(node) {
    if (ts.isConditionalExpression(node)) {
      visit(node.whenTrue);
      visit(node.whenFalse);
    } else if (ts.isStringLiteralLike(node)) {
      collect(node.text);
    } else if (ts.isTemplateExpression(node)) {
      // Mark interpolations so a class prefix cannot match a complete token.
      const parts = [
        node.head.text,
        ...node.templateSpans.map((span) => span.literal.text),
      ];
      collect(parts.join("#"));
      for (const span of node.templateSpans) visit(span.expression);
    } else ts.forEachChild(node, visit);
  }
  visit(value);
  return found;
}

function attribute(ts, node, name) {
  const attr = node.attributes.properties.find(
    (p) => ts.isJsxAttribute(p) && p.name.text === name,
  )?.initializer;
  return attr && ts.isJsxExpression(attr) ? attr.expression : attr;
}

function literal(ts, node, name) {
  const value = attribute(ts, node, name);
  return value && ts.isStringLiteralLike(value) ? value.text : undefined;
}

function isFormField(ts, node) {
  return node.attributes.properties.some(
    (p) =>
      ts.isJsxAttribute(p) &&
      ["name", "value", "required", "form"].includes(p.name.text),
  );
}

function controlOwner(ts, node, file) {
  const tag = node.tagName.text;
  if (file.startsWith(ui + "views/")) {
    if (
      tag === "input" &&
      literal(ts, node, "type") === "checkbox" &&
      !isFormField(ts, node)
    )
      return "PreferenceSwitch";
    if (tag === "button" && literal(ts, node, "role") === "switch")
      return "SwitchButton";
  }
  if (!file.startsWith(controls)) return;
  if (tag === "SettingsTextField" && literal(ts, node, "type") === "number")
    return "SettingsNumberField";
  if (tag === "LabelWithHoverEffect" || tag === "SwitchLabelWithHoverEffect") {
    const control = attribute(ts, node, "control");
    if (
      control &&
      ts.isJsxSelfClosingElement(control) &&
      control.tagName.text === "Switch"
    )
      return "SettingsSwitch";
  }
}

export function widgetCheck(ts) {
  const missing = new Set(owners.keys());

  function forFile(src, issues) {
    const file = src.fileName;
    if (
      !/\.[jt]sx$/.test(file) ||
      /(\.(test|spec)|testfixtures?)\.[jt]sx$/i.test(file) ||
      /\/(__tests__|__fixtures__|fixtures|qa)\//.test(file)
    )
      return;
    const inExtension = file.startsWith(extension);

    function check(node, name, declaration = false) {
      const owner = owners.get(name);
      if (!owner || owner.startsWith(extension) !== inExtension) return;
      if (file === owner) {
        if (declaration) missing.delete(name);
        return;
      }
      const { line } = src.getLineAndCharacterOfPosition(node.getStart(src));
      issues.push(
        file + ":" + (line + 1) + ": reuse " + name + " from " + owner,
      );
    }

    return (node) => {
      const name = declaredName(ts, node);
      if (name) check(node, name, true);
      if (
        !inExtension &&
        ts.isJsxAttribute(node) &&
        node.name.text === "className" &&
        node.initializer
      )
        for (const widget of classOwners(ts, node.initializer))
          check(node, widget);
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
        check(node, controlOwner(ts, node, file));
    };
  }

  return {
    forFile,
    missing: () =>
      [...missing].map(
        (name) => owners.get(name) + ": missing canonical " + name,
      ),
  };
}
