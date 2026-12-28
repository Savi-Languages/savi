import assert from "node:assert/strict";
import test from "node:test";
import { lint, scan } from "./lint-ui.mjs";

const view = "packages/ui/src/views/card.css";
const host = "apps/mobile/src/Player.tsx";
const base = "packages/ui/src/coast/";

test("only the shared palette can define Coast tokens", async () => {
  const css = "[data-coast=dark] { --coast-ink: #f4f8ff; }";
  assert.deepEqual(await lint(base + "tokens.css", css), []);
  assert.match((await lint(view, css)).join(" "), /tokens.css/);
  const mixed = `
  .old { color: red }
  .coast-title { color: var(--coast-ink); background: transparent }
  .coast-label { color: var(--coast-ink, #1355e5) }
  [data-coast] strong { color: var(--accent) }`;
  const issues = await lint(view, mixed);
  assert.equal(issues.length, 3);
  assert.match(issues[1], /card.css:4:/);
});

test("protect focus and respect the motion preference", async () => {
  const css = `
  /* .coast-label { color:red } */
  .coast-cover {
    &:focus-visible { outline: none; }
    &:hover { transform: scale(1.1); }
  }
  @media (prefers-reduced-motion: no-preference) {
    .coast-cover:hover { transform: scale(1.1); transition: transform .2s }
  }`;
  const issues = await lint(view, css);
  assert.equal(issues.length, 2);
  assert.match(issues[0], /focus/);
  assert.match(issues[1], /motion/);
  assert.deepEqual(await lint(view, ".old { color: var(--text) }"), []);
});

test("contrast applies before a screen imports Coast", async () => {
  const bad = [
    ".old { color: var(--coast-accent) }",
    "input::placeholder { opacity: .5 }",
    ".label, button:disabled { opacity: 0.8 }",
    ".meta { color: #aabbcc }",
    "rt { opacity: 83% }",
  ];
  for (const css of bad) {
    const { issues } = await scan([view], () => css);
    assert.match(issues.join(" "), /opaque/);
  }
  for (const attr of [
    'className="text-red-300"',
    'className="text-muted/60"',
    'className="hover:opacity-90"',
    'className="text-[#333]"',
    'style={{color: "white"}}',
    "style={{opacity: 0.65}}",
  ]) {
    const issues = await lint(host, "<p " + attr + "/>");
    assert.match(issues[0], /opaque/);
  }
  const shared = 'const labels = { age: "text-red-300" };';
  assert.match((await lint(host, shared))[0], /opaque/);
  const ok = '<p className="text-sm/6 text-muted disabled:opacity-50"/>';
  assert.deepEqual(await lint(host, ok), []);
  assert.deepEqual(await lint(view, "button:disabled {opacity: .4}"), []);
});

test("pair accent fills with readable foregrounds", async () => {
  const fill = "background-color: var(--coast-accent)";
  const wrong = "color: var(--coast-surface)";
  for (const rule of [
    fill + "; " + wrong,
    wrong + "; " + fill.replace("-color", ""),
  ]) {
    const issues = await lint(view, "button { " + rule + " }");
    assert.match(issues.join(" "), /--coast-on-accent/);
  }
  const valid = "button { " + fill + "; color: var(--coast-on-accent) }";
  assert.deepEqual(await lint(view, valid), []);
});

test("follow Coast markup through wrappers and aliased imports", async () => {
  const viewCode = `import { ChoiceGroup as Pick } from "@ui/coast/ChoiceGroup";
  const msg = '<div className="coast-fake" onClick={f}/>';
  const screen = <main>
    <div onClick={old} />
    <section data-coast="light">
      <div onClick={f}>Listen</div>
      <button type="button" onClick={f}>Read</button>
    </section>
    <Pick style={{color: 'red'}} />
    <div className={active ? 'coast-active' : ''} style={{width: size}} />
  </main>`;
  const issues = await lint(host, viewCode);
  assert.equal(issues.length, 2);
  assert.match(issues[0], /Player.tsx:6:.*button/);
  assert.match(issues[1], /Player.tsx:9:.*style/);
  const invalid = '<button data-coast="ocean">Read</button>';
  assert.match((await lint(host, invalid)).join(" "), /light or dark/);
});

test("keep icon colors in the theme and allow computed layout", async () => {
  const icon = '<svg className="coast-icon" fill="#fff"/>';
  assert.match((await lint(host, icon)).join(" "), /currentColor/);
  const good = icon.replace("#fff", "currentColor");
  assert.deepEqual(await lint(host, good), []);
  const moving = '<button style={{transform: "scale(2)"}}/>';
  assert.match((await lint(base + "Action.tsx", moving)).join(" "), /style/);
});

test("check expression-wrapped colors like quoted colors", async () => {
  for (const attr of ["fill", "stroke", "color"]) {
    const icon = (value) => `<svg className="coast-icon" ${attr}=${value}/>`;
    for (const value of ['"#fff"', '{"#fff"}', "{'red'}", "{`red`}"]) {
      assert.match((await lint(host, icon(value))).join(" "), /currentColor/);
    }
    for (const value of ['{"currentColor"}', '{"var(--coast-ink)"}', "{x}"]) {
      assert.deepEqual(await lint(host, icon(value)), []);
    }
  }
});

test("check new files before staging and skip test fixtures", async () => {
  const css = ".coast-row { color:#000 }";
  const files = new Map([
    [base + "tokens.css", ":root { --coast-ink: #101e33 }"],
    [view, css],
    [base + "item.css", ".item {color:red}"],
    [base + "action.tsx", "<span onClick={f}/>"],
    [base + "example.test.tsx", "<div onClick={f}/>"],
    ["docs/coast/example.css", css],
  ]);
  const { issues, checked } = await scan([...files.keys()], (p) =>
    files.get(p),
  );
  assert.equal(checked, 4);
  assert.equal(issues.length, 3);
});

test("a host only uses tokens defined in the shared palette", async () => {
  const files = new Map([
    [base + "tokens.css", ":root { --coast-ink: #101e33 }"],
    [view, ".coast-title { color: var(--coast-ink) }"],
    ["apps/web/src/index.css", "h2 { color: var(--coast-inx) }"],
  ]);
  const { issues } = await scan([...files.keys()], (p) => files.get(p));
  assert.equal(issues.length, 1);
  assert.match(issues[0], /index.css:1: Unknown Coast token --coast-inx/);
});

test("Soak UI rules across apps and packages", async () => {
  const { issues } = await scan();
  assert.deepEqual(issues, [], issues.join("\n"));
});

test("legacy screens work before the first Coast import", async () => {
  const { issues } = await scan([view], () => ".old-item {}");
  assert.deepEqual(issues, []);
});

test("Coast cannot silently lose its token palette", async () => {
  const { issues } = await scan([view], () => ".coast-item {}");
  assert.match(issues.join(" "), /tokens\.css/);
});
