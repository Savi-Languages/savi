import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { imports } from "./lint-architecture.mjs";
import { widgetCheck } from "./widget-ownership.mjs";

const ts = createRequire(
  new URL("../../packages/ui/package.json", import.meta.url),
)("typescript");
const ui = "packages/ui/src/views/";
const extension = "apps/extension/src/ui/components/";
function check(text, file = ui + "AnotherPage.tsx") {
  return imports(file, text, widgetCheck(ts));
}

test("imports, composition and test doubles can use canonical names", () => {
  assert.deepEqual(
    check(`
    import KanjiCard from "./KanjiCard";
    export { KanjiCard };
    const card = <KanjiCard kanji="分" />;
    const label = <p className="reading-passage-translation" />;
    const current = root.closest(".reading-reader");
  `),
    [],
  );
  assert.deepEqual(check("class KanjiCard {}", ui + "Example.test.tsx"), []);
});

test("allow lazy imports and local fixtures", () => {
  const lazy = 'const KanjiCard = React.lazy(() => import("./KanjiCard"))';
  assert.deepEqual(check(lazy), []);
  for (const fixture of [
    "AuthGate.recovery.testFixtures.tsx",
    "playerTestFixture.tsx",
    "__fixtures__/Mock.tsx",
  ])
    assert.deepEqual(check("function Listening() {}", ui + fixture), []);
});

test("reject a second declaration, including wrapped components", () => {
  for (const code of [
    "export function KanjiCard() {}",
    "const KanjiCard = memo(() => null)",
    "const KanjiCard = React.memo(React.forwardRef(() => null))",
    "const KanjiCard = () => null",
    "class KanjiCard extends Component {}",
  ]) {
    const [error] = check(code);
    assert.match(error, /:1: reuse KanjiCard from .*views\/KanjiCard.tsx/);
  }
});

test("renaming the component does not allow copying its markup", () => {
  for (const [jsx, name] of [
    ['<article className="card coast-kanji-card" />', "KanjiCard"],
    [
      '<div className={["reading-reader", extra].join(" ")} />',
      "ReadListenPage",
    ],
    ["<div className={`other ${extra} coast-kanji-grid`} />", "KanjiSection"],
    ['<div className={on ? "coast-choice" : ""} />', "ChoiceGroup"],
    ['<input type={"checkbox"} />', "PreferenceSwitch"],
    ['<button role="switch" />', "SwitchButton"],
  ]) {
    const [error] = check("const view =\n" + jsx);
    assert.ok(error?.includes(":2: reuse " + name + " from "), error);
  }
});

test("keep separate semantics and design systems independent", () => {
  assert.deepEqual(check('<button role="checkbox" />'), []);
  assert.deepEqual(check('<input type="radio" />'), []);
  assert.deepEqual(check("<input type={checkbox} />"), []);
  assert.deepEqual(
    check('<input name="terms" type="checkbox" required />'),
    [],
  );
  assert.deepEqual(check("<p className={`reading-reader${suffix}`} />"), []);
  const path = extension + "SomeSettings.tsx";
  assert.deepEqual(check('<input type="checkbox" />', path), []);
  const code = "const SettingsNumberField = () => null";
  assert.match(check(code, path)[0], /reuse SettingsNumberField/);
  assert.deepEqual(check(code), []);
});

test("distinguish settings controls from projection fields", () => {
  const path = extension + "Example.tsx";
  const copy = "<LabelWithHoverEffect control={<Switch />} />";
  assert.match(check(copy, path)[0], /reuse SettingsSwitch/);
  assert.match(
    check('<SettingsTextField type="number" />', path)[0],
    /reuse SettingsNumberField/,
  );
  assert.deepEqual(check('<TextField type="number" />', path), []);
  assert.deepEqual(
    check("<LabelWithHoverEffect control={<Radio />} />", path),
    [],
  );
});

test("only the designated owner satisfies the required implementation", () => {
  const widgets = widgetCheck(ts);
  const path = ui + "KanjiCard.tsx";
  const code = `export default function KanjiCard() {
    return <article className="coast-kanji-card" />;
  }`;
  const missing = () => widgets.missing().some((m) => m.startsWith(path));
  imports(ui + "Other.tsx", code, widgets);
  imports(path, 'export { default } from "./Other";', widgets);
  imports(path, "const KanjiCard = load()", widgets);
  assert.ok(missing());
  assert.deepEqual(imports(path, code, widgets), []);
  assert.ok(!missing());
});
