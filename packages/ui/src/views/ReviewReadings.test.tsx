// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readCardDisplay } from "../lib/reviewCard";
import { startSession } from "../lib/reviewSession";
import type { ResolvedLine } from "../lib/encounterLine";
import type { WatchReviewItem } from "../lib/watchReview";
import { CardStage } from "./review/CardStage";
import { WatchingReviewCard } from "./review/WatchingReviewCard";

const mock = vi.hoisted(() => ({
  load: vi.fn(),
  fetch: vi.fn(),
  rate: vi.fn(),
}));
vi.mock("../lib/studyApi", () => ({
  studyApi: () => ({ baseUrl: "http://localhost", fetchRaw: mock.fetch }),
}));
vi.mock("../lib/reviewCard", async (original) => ({
  ...(await original<typeof import("../lib/reviewCard")>()),
  loadReviewCard: mock.load,
}));
vi.mock("./ReviewTargetPicker", () => ({ default: () => null }));
vi.mock("./ReviewLineMeaning", () => ({ default: () => null }));

const tokens = [
  { text: "🌅" },
  { text: "夕暮れ", reading: "ユウグレ" },
  { text: "に" },
  { text: "切符" },
  { text: "を買う。" },
  { text: "明日", reading: "アシタ" },
  { text: "も" },
  { text: "明日", reading: "アス" },
  { text: "も。" },
];
const line = tokens.map((token) => token.text).join("");
const item = {
  id: "qa",
  lang: "ja",
  episodeId: "train",
  episodeTitle: "At the station",
  focus: "明日",
  lineText: line,
  meaning: "tomorrow",
} as WatchReviewItem;
const display = { ...readCardDisplay(), kanji: false, screenshot: false };

function mixed(revealed: boolean, offline = false) {
  const session = startSession([
    {
      lemma: item.focus,
      direction: "production",
      urgency: 0,
      senses: [
        {
          senseKey: "day",
          gloss: "tomorrow",
          generated: false,
          urgency: 0,
          retrievability: 1,
        },
      ],
    },
  ]);
  return (
    <CardStage
      display={display}
      updateDisplay={vi.fn()}
      onExit={vi.fn()}
      resolving={false}
      session={{ ...session, flipped: revealed, offline }}
      lang="ja"
      presented={
        offline
          ? { context: null, line: null }
          : {
              context: { surface: item.focus, atMs: 0 },
              line: {
                text: line,
                startMs: 0,
                endMs: 3000,
                episode: {
                  id: item.episodeId,
                  title: item.episodeTitle,
                  lang: "ja",
                },
              } as ResolvedLine,
            }
      }
      onPlayWord={vi.fn()}
      onPlayLine={vi.fn()}
      loadingLine={null}
      failedLine={null}
      estimates={false}
      recordedAudio={false}
      canSpeak={false}
      onFlip={vi.fn()}
      onRate={mock.rate}
      onUndo={vi.fn()}
    />
  );
}
function episode(revealed: boolean) {
  return (
    <WatchingReviewCard
      item={item}
      items={[item]}
      reviewCard={{ current: null }}
      busy={false}
      markingKnown={false}
      rate={mock.rate}
      production
      gradeCard={mock.rate}
      answer={{ revealed, translation: null, reveal: vi.fn() }}
      audio={{
        audioState: "idle",
        audioMessage: "",
        speaking: { current: false },
        play: vi.fn(),
      }}
      cardDisplay={display}
      setCardDisplay={vi.fn()}
      skip={vi.fn()}
      addSelectedTargets={vi.fn()}
    />
  );
}

function setup() {
  mock.load.mockResolvedValue({
    html:
      '<div class="reading">あした</div>' +
      '<div class="pitch">First reading pitch</div>',
    media: {},
    enriched: true,
    source: "anki",
  });
  mock.fetch.mockImplementation(async (url: string) => {
    const term = decodeURIComponent(url.split("/").pop()!);
    const readings =
      term === "切符" ? ["キップ"] : term === "明日" ? ["あした", "あす"] : [];
    return {
      ok: true,
      json: async () =>
        term === "tokenize"
          ? { tokens }
          : {
              lang: "ja",
              term,
              entries: [{ kanji: [term], readings, senses: [] }],
            },
    };
  });
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("reveals a saved set without requesting hosted card details", () => {
  setup();
  render(mixed(true, true));
  const stage = document.querySelector(".coast-studio")!.shadowRoot!;
  expect(stage.textContent).toContain("tomorrow");
  expect(mock.fetch).not.toHaveBeenCalled();
  expect(mock.load).not.toHaveBeenCalled();
});

it.each([
  ["mixed", mixed],
  ["episode", episode],
] as const)(
  "reveals occurrence-specific Japanese help only on the %s answer",
  async (_, view) => {
    setup();
    const { rerender } = render(view(false));
    const stage = () =>
      view === mixed
        ? document
            .querySelector(".coast-studio")!
            .shadowRoot!.querySelector<HTMLElement>(".sessionStage")!
        : document.body;
    expect(within(stage()).getByText("Show answer")).toBeTruthy();
    expect(stage().textContent).not.toMatch(/夕暮れ|明日|あした|whole word/);
    expect(mock.fetch).not.toHaveBeenCalled();
    expect(mock.load).not.toHaveBeenCalled();
    rerender(view(true));
    const answer = within(stage());
    const words = await answer.findAllByRole("button", {
      name: "Look up 明日",
    });
    expect(words).toHaveLength(2);
    const help = () => answer.getByLabelText("Word definition");
    fireEvent.focus(answer.getByRole("button", { name: "Look up 夕暮れ" }));
    expect(help().textContent).toMatch(/ぐれ.*くれ/);
    fireEvent.click(answer.getByRole("button", { name: "Look up 切符" }));
    await within(help()).findByText(/silent beat/);
    expect(
      help().querySelector("strong")?.nextElementSibling?.textContent,
    ).toBe("きっぷ");
    fireEvent.click(words[0]);
    expect(help().textContent).toMatch(/whole word.*bright.*day/);
    fireEvent.click(words[1]);
    expect(help().textContent).not.toContain("whole word");
    expect(within(help()).getByText("あす")).toBeTruthy();
    // Scrolling up to Card details may place the first word under the cursor.
    fireEvent.mouseEnter(words[0]);
    fireEvent.click(answer.getByRole("button", { name: "Card details" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toContain("First reading pitch");
    expect(dialog.textContent).not.toContain("あした");
    expect(mock.rate).not.toHaveBeenCalled();
  },
);

it.each([0, 1])("binds the episode sheet to occurrence %i", async (index) => {
  setup();
  render(episode(true));
  const words = await screen.findAllByRole("button", { name: "Look up 明日" });
  fireEvent.click(words[index]);
  fireEvent.click(screen.getByRole("button", { name: "Card details" }));
  const dialog = await screen.findByRole("dialog");
  const pitch = within(dialog).queryByText("First reading pitch");
  expect(Boolean(pitch)).toBe(index === 0);
  const selected = dialog.querySelector("mark");
  expect(selected?.previousSibling?.textContent).toBe(
    line.slice(0, index ? line.lastIndexOf("明日") : line.indexOf("明日")),
  );
  expect(mock.rate).not.toHaveBeenCalled();
});
