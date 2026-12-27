// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  splitCardSections,
  readCardDisplay,
  saveCardDisplay,
} from "../lib/reviewCard";
import CardPreferences, { playAfterReveal } from "./CardPreferences";
import { safeCardNode, CardDisplayOptions } from "./ReviewCardDetails";
it("keeps question and reveal audio independent across openings", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  });
  const close = vi.fn();
  const sheet = () =>
    render(
      <CardPreferences
        value={readCardDisplay()}
        onChange={saveCardDisplay}
        close={close}
      />,
    );
  const toggle = (name: string) =>
    screen.getByRole("checkbox", { name }) as HTMLInputElement;
  const first = sheet();
  expect(playAfterReveal()).toBe(false);
  fireEvent.click(toggle("Word audio"));
  fireEvent.click(toggle("Play the line after reveal"));
  fireEvent.click(toggle("Pitch accent"));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(close).toHaveBeenCalledOnce();
  first.unmount();
  sheet();
  expect(playAfterReveal()).toBe(true);
  expect(toggle("Word audio").checked).toBe(false);
  expect(toggle("Pitch accent").checked).toBe(false);
  expect(toggle("Word reading").checked).toBe(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("renders saved JMdict labels while preserving authored grammar tags", () => {
  const sections = splitCardSections(
    '<div class="section"><div class="section-title">Meanings</div>' +
      '<div class="sense"><span class="pos">CommonNoun</span></div>' +
      '<div class="sense"><span class="pos">GodanVerb</span></div>' +
      '<div class="sense"><span class="pos">JLPT N4</span></div></div>',
  );
  const tags = sections.meaning?.[0]?.querySelectorAll(".pos");
  expect(Array.from(tags ?? [], (tag) => tag.textContent)).toEqual([
    "noun",
    "godan verb",
    "JLPT N4",
  ]);
});
it(
  "renders rich Anki markup without scripts, event handlers or external " +
    "media",
  () => {
    const sections = splitCardSections(
      '<div class="section"><div class="section-title">読み方</div><div ' +
        'class="furigana"><ruby ' +
        'onclick="alert(1)">字<rt>じ</rt></ruby><script>bad()</script><img ' +
        'src="https://tracking.example/a.jpg"><iframe ' +
        'src="https://evil.example"></iframe></div></div>',
    );
    const { container } = render(
      <>{sections.furigana?.map((el, i) => safeCardNode(el, {}, i))}</>,
    );
    expect(screen.getByText("じ")).toBeTruthy();
    expect(container.querySelector("script,iframe,img,[onclick]")).toBeNull();
  },
);
it("shows only supplied local screenshots", () => {
  const sections = splitCardSections(
    '<img class="savi-shot" src="savi_frame.jpg" onerror="bad()">',
  );
  render(
    <>
      {safeCardNode(
        sections.screenshot![0],
        { "savi_frame.jpg": "data:image/jpeg;base64,YQ==" },
        0,
      )}
    </>,
  );
  expect(screen.getByRole("img").getAttribute("src")).toBe(
    "data:image/jpeg;base64,YQ==",
  );
});
it("lets readers choose and persist each card section", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  });
  const value = readCardDisplay();
  const onChange = vi.fn();
  render(<CardDisplayOptions value={value} onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: "Card display" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Kanji and mnemonics" }),
  );
  saveCardDisplay(onChange.mock.calls[0][0]);
  expect(value.kanji).toBe(true);
  expect(readCardDisplay().kanji).toBe(false);
  expect(readCardDisplay().screenshot).toBe(true);
});

it(
  "shows RTK stories only, " +
    "including when loading older cached Anki markup",
  () => {
    const doc = new DOMParser().parseFromString(
      '<div class="kanji-block"><div class="kanji-story"><span ' +
        'class="kanji-story-src">Mine</span> Personal story</div><div ' +
        'class="kanji-story"><span class="kanji-story-src">RTK</span> ' +
        'Community story</div><div class="kanji-story">Unlabelled legacy ' +
        "story</div></div>",
      "text/html",
    );
    const { container } = render(<>{safeCardNode(doc.body, {}, 0)}</>);
    expect(container.textContent).toContain("Community story");
    expect(container.textContent).not.toContain("Personal story");
    expect(container.textContent).not.toContain("Unlabelled legacy story");
  },
);
