// @vitest-environment jsdom
import {
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
  act,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const fetchRaw = vi.hoisted(() => vi.fn());
vi.mock("../lib/instances", () => ({
  daemonApi: {
    hasBaseUrl: true,
    baseUrl: "http://daemon",
    token: "test",
    fetchRaw,
  },
}));
import { offlineReadingDictionary } from "../lib/offlineReadingDictionary";
import ReviewSentence from "./ReviewSentence";
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});
const tokens = [
  { text: "手中", lemma: "手中", reading: "しゅちゅう" },
  { text: "に" },
  { text: " " },
  { text: "ある", lemma: "ある" },
  { text: "？" },
];
const entry = (meaning: string) => ({
  entries: [
    { readings: ["しゅちゅう"], senses: [{ pos: [], glosses: [meaning] }] },
  ],
});
const response = (value: unknown) => ({ ok: true, json: async () => value });
it(
  "preserves sentence spaces and provides hover, keyboard and tap lookup " +
    "without grading",
  async () => {
    fetchRaw.mockImplementation(async (url: string) =>
      response(url.endsWith("tokenize") ? { tokens } : entry("in one’s hands")),
    );
    render(<ReviewSentence text="手中に ある？" lang="ja" />);
    const word = await screen.findByRole("button", { name: "Look up 手中" });
    expect(word.closest("p")?.textContent).toBe("手中に ある？");
    fireEvent.mouseEnter(word);
    expect(await screen.findByText("in one’s hands")).toBeTruthy();
    expect(fetchRaw.mock.calls[1][0]).toContain("/dict/ja/");
    fireEvent.keyDown(word, { key: "Escape" });
    expect(screen.queryByLabelText("Word definition")).toBeNull();
    fireEvent.focus(word);
    expect(await screen.findByText("in one’s hands")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Close word definition" }),
    );
    fireEvent.click(word);
    expect(await screen.findByText("in one’s hands")).toBeTruthy();
    expect(fetchRaw).toHaveBeenCalledTimes(2);
  },
);
it("ignores a slow definition after moving to another word", async () => {
  let resolve!: (r: unknown) => void;
  fetchRaw.mockImplementation(async (url: string) =>
    url.endsWith("tokenize")
      ? response({ tokens })
      : url.endsWith(encodeURIComponent("手中"))
        ? new Promise((r) => {
            resolve = r;
          })
        : response(entry("to exist")),
  );
  render(<ReviewSentence text="手中に ある？" lang="ja" />);
  fireEvent.mouseEnter(
    await screen.findByRole("button", { name: "Look up 手中" }),
  );
  fireEvent.mouseEnter(screen.getByRole("button", { name: "Look up ある" }));
  expect(await screen.findByText("to exist")).toBeTruthy();
  await act(async () => resolve(response(entry("stale meaning"))));
  expect(screen.queryByText("stale meaning")).toBeNull();
});
it("limits lookup to three entries of three meanings each", async () => {
  const senses = ["one", "two", "three", "four", "five"].map((meaning) => ({
    pos: [],
    glosses: [meaning],
  }));
  fetchRaw.mockResolvedValueOnce(response({ tokens })).mockResolvedValueOnce(
    response({
      entries: ["a", "b", "c", "d"].map((reading) => ({
        readings: [reading],
        senses,
      })),
    }),
  );
  render(<ReviewSentence text="手中に ある？" lang="ja" />);
  fireEvent.click(await screen.findByRole("button", { name: "Look up 手中" }));
  expect(await screen.findAllByText("three")).toHaveLength(3);
  expect(screen.queryByText("four")).toBeNull();
  expect(screen.queryByText("d")).toBeNull();
  expect(screen.queryByRole("button", { name: /All 5 meanings/ })).toBeNull();
});
it(
  "keeps the original sentence when " + "tokenization fails and retries",
  async () => {
    fetchRaw
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce(response({ tokens }));
    render(<ReviewSentence text="手中に ある？" lang="ja" />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Word lookup unavailable/ }),
    );
    expect(
      await screen.findByRole("button", { name: "Look up 手中" }),
    ).toBeTruthy();
  },
);
it("reports lookup failures and lets the same word retry", async () => {
  fetchRaw
    .mockResolvedValueOnce(response({ tokens }))
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce(response(entry("recovered")));
  render(<ReviewSentence text="手中に ある？" lang="ja" />);
  const word = await screen.findByRole("button", { name: "Look up 手中" });
  fireEvent.click(word);
  await screen.findByText(/Definition could not load/);
  fireEvent.click(word);
  await waitFor(() => expect(screen.getByText("recovered")).toBeTruthy());
});

it(
  "shows kanji meanings, readings and components with RTK stories only, " +
    "including cached lookups",
  async () => {
    const result = {
      ...entry("superior"),
      kanji: [
        {
          kanji: "優",
          keyword: "tenderness",
          on: ["ユウ"],
          kun: ["すぐ.れる"],
          components: ["person", "melancholy"],
          story: "Private Mine story",
          communityStory: "RTK memory aid",
        },
        {
          kanji: "秀",
          keyword: "excel",
          on: ["シュウ"],
          kun: ["ひい.でる"],
          components: [],
        },
      ],
    };
    fetchRaw.mockImplementation(async (url: string) =>
      response(
        url.endsWith("tokenize") ? { tokens: [{ text: "優秀" }] } : result,
      ),
    );
    render(<ReviewSentence text="優秀" lang="ja" />);
    const word = await screen.findByRole("button", { name: "Look up 優秀" });
    fireEvent.click(word);
    expect(
      await screen.findByRole("heading", { name: "Kanji breakdown" }),
    ).toBeTruthy();
    expect(screen.getByText("tenderness")).toBeTruthy();
    expect(screen.getByText("excel")).toBeTruthy();
    expect(screen.getByText("RTK #1068")).toBeTruthy();
    expect(screen.getAllByText(/^JLPT N[1-5]$/)).toHaveLength(2);
    expect(screen.getByText(/person · melancholy/)).toBeTruthy();
    expect(screen.getByText(/すぐ.れる/)).toBeTruthy();
    expect(screen.getByText("RTK memory aid")).toBeTruthy();
    expect(screen.queryByText("Private Mine story")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Close word definition" }),
    );
    fireEvent.click(word);
    expect(await screen.findByText("tenderness")).toBeTruthy();
    expect(fetchRaw).toHaveBeenCalledTimes(2);
  },
);

it("distinguishes the spoken form from the headword", async () => {
  const tokens = [{ text: "来た", lemma: "来る", reading: "キタ" }];
  fetchRaw.mockImplementation(async (url: string) =>
    response(url.endsWith("tokenize") ? { tokens } : entry("come")),
  );
  render(<ReviewSentence text="来た" lang="ja" />);
  fireEvent.click(await screen.findByRole("button", { name: "Look up 来た" }));
  await screen.findByText("come");
  const panel = screen.getByLabelText("Word definition");
  expect(panel.querySelector("strong")?.textContent).toBe("来た");
  expect(panel.textContent).toContain("きた");
  expect(panel.textContent).toContain("Dictionary form 来る");
});

it("explains an unambiguous offline reading", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  vi.spyOn(offlineReadingDictionary, "available").mockResolvedValue(true);
  vi.spyOn(offlineReadingDictionary, "lookup").mockResolvedValue({
    term: "切符",
    lang: "ja",
    entries: [
      {
        kanji: ["切符"],
        readings: ["キップ"],
        senses: [{ pos: [], glosses: ["ticket"] }],
      },
    ],
  });
  render(<ReviewSentence text="切符" lang="ja" />);
  fireEvent.click(await screen.findByRole("button", { name: "Look up 切符" }));
  await screen.findByText("ticket");
  expect(screen.queryByText(/silent beat/)).toBeTruthy();
  expect(fetchRaw).not.toHaveBeenCalled();
});

it("uses the selected occurrence even when both share a lookup", async () => {
  const tokens = [
    { text: "明日", reading: "アシタ" },
    { text: "も" },
    { text: "明日", reading: "アス" },
  ];
  fetchRaw.mockImplementation(async (url: string) =>
    response(
      url.endsWith("tokenize")
        ? { tokens }
        : {
            term: "明日",
            lang: "ja",
            entries: [
              {
                readings: ["あした", "あす"],
                senses: [{ pos: [], glosses: ["tomorrow"] }],
              },
            ],
          },
    ),
  );
  render(<ReviewSentence text="明日も明日" lang="ja-JP" />);
  const buttons = await screen.findAllByRole("button", {
    name: "Look up 明日",
  });
  fireEvent.click(buttons[0]);
  await screen.findByText("tomorrow");
  expect(screen.queryByText(/whole word/)).toBeTruthy();
  fireEvent.click(buttons[1]);
  const move = (index: number, dx: number) => {
    const event = createEvent.mouseMove(buttons[index]);
    Object.defineProperty(event, "movementX", { value: dx });
    fireEvent(buttons[index], event);
  };
  move(1, 1);
  fireEvent.mouseEnter(buttons[0]);
  move(0, 0);
  expect(buttons[1].getAttribute("aria-expanded")).toBe("true");
  expect(screen.queryByText(/whole word/)).toBeNull();
  expect(screen.getByText("あす")).toBeTruthy();
  move(0, 8);
  expect(buttons[0].getAttribute("aria-expanded")).toBe("true");
  fireEvent.mouseEnter(buttons[1]);
  expect(buttons[1].getAttribute("aria-expanded")).toBe("true");
  fireEvent.focus(buttons[0]);
  expect(screen.queryByText(/whole word/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Close word definition" }),
  );
  fireEvent.mouseEnter(buttons[1]);
  expect(buttons[1].getAttribute("aria-expanded")).toBe("true");
  fireEvent.focus(buttons[0]);
  fireEvent.keyDown(buttons[0], { key: "Escape" });
  fireEvent.mouseEnter(buttons[1]);
  expect(buttons[1].getAttribute("aria-expanded")).toBe("true");
  expect(fetchRaw).toHaveBeenCalledTimes(2);
});

it("looks up a new word in the installed pack with no requests", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  vi.spyOn(offlineReadingDictionary, "available").mockResolvedValue(true);
  const lookup = vi
    .spyOn(offlineReadingDictionary, "lookup")
    .mockResolvedValue({
      term: "電車",
      lang: "ja",
      entries: [
        {
          kanji: ["電車"],
          readings: ["でんしゃ"],
          senses: [{ pos: [], glosses: ["electric train"] }],
        },
      ],
    });
  render(<ReviewSentence text="電車 に乗る。" lang="ja" />);
  const word = await screen.findByRole("button", { name: "Look up 電車" });
  expect(word.closest("p")?.textContent).toBe("電車 に乗る。");
  fireEvent.click(word);
  expect(await screen.findByText("electric train")).toBeTruthy();
  expect(screen.getByText("Offline dictionary")).toBeTruthy();
  expect(lookup).toHaveBeenCalledWith("ja", "電車");
  expect(fetchRaw).not.toHaveBeenCalled();
});

it("keeps an offline sentence readable without a pack", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  vi.spyOn(offlineReadingDictionary, "available").mockResolvedValue(false);
  render(<ReviewSentence text="電車" lang="ja" />);
  await screen.findByRole("button", { name: /Word lookup unavailable/ });
  expect(screen.getByText("電車")).toBeTruthy();
  expect(fetchRaw).not.toHaveBeenCalled();
});
