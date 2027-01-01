// @vitest-environment jsdom
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  episode,
  flush,
  installPlayerFixture,
  mount,
  play,
  playerMocks,
} from "./playerTestFixture";
import PlayerView from "../PlayerView";

installPlayerFixture();
afterEach(() => localStorage.clear());

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
async function options() {
  click("Player settings");
  fireEvent.click(screen.getByText("Transcript display"));
  await screen.findByRole("group", { name: "Listening captions" });
}
async function select(name: string) {
  await options();
  click(name);
  fireEvent.keyDown(screen.getByText(name), { key: "Escape" });
}

it("counts departures from assisted Listen without grading", async () => {
  playerMocks.state.lineCount = 3;
  await mount();
  click("Listen");
  click("Read");
  await select("Delayed");
  click("Read");
  click("Listen");
  click("Read");
  click("Listen");
  click("Reveal line");
  click("Open transcript");
  await options();
  expect(
    screen.getByText(/1 manual reveal\b.*2 switches to Read/),
  ).toBeTruthy();
  click("Full");
  expect(screen.getByText(/Full this session · 1 switch to Read/)).toBeTruthy();
  click("Unfamiliar words");
  expect(screen.getByText(/0 manual reveals.*0 switches to Read/)).toBeTruthy();
  click("Delayed");
  expect(
    screen.getByText(/1 manual reveal\b.*2 switches to Read/),
  ).toBeTruthy();
  expect(playerMocks.state.enqueued).toEqual([]);
});

it("replays one cue in full without changing caption mode", async () => {
  playerMocks.state.lineCount = 3;
  playerMocks.state.introMs = 0;
  const { container, media } = await mount();
  act(() => media.metadata());
  click("Listen");
  await select("Delayed");
  await flush();
  act(() => media.at(12.8));
  const listen = within(container.querySelector<HTMLElement>(".book-listen")!);
  expect(listen.getByText("line 1")).toBeTruthy();
  click("Replay with full text");
  await flush();
  expect(media.m.currentTime).toBe(10);
  expect(media.m.paused).toBe(false);
  act(() => media.at(10.5));
  expect(listen.getByText("line 1")).toBeTruthy();
  click("Replay with full text");
  await flush();
  expect(media.m.currentTime).toBe(10);
  act(() => media.at(10.5));
  fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
    target: { value: "10000" },
  });
  await flush();
  expect(listen.queryByText("line 1")).toBeNull();
  expect(listen.getByText("Reveal line")).toBeTruthy();
  click("Replay with full text");
  await flush();
  expect(listen.getByText("line 1")).toBeTruthy();
  act(() => media.at(14.1));
  expect(media.m.paused).toBe(true);
  act(() => media.at(20.1));
  expect(listen.queryByText("line 1")).toBeNull();
  expect(listen.getByText("Reveal line")).toBeTruthy();
  await options();
  expect(screen.getByText(/1 manual reveal\b/)).toBeTruthy();
  expect(playerMocks.state.enqueued).toEqual([]);
});

it("uses the selected caption language for heard text", async () => {
  playerMocks.state.lineCount = 3;
  const source = await import("../../lib/audioSource");
  const track = await source.resolveSidecar(episode);
  vi.spyOn(source, "resolveSidecar").mockResolvedValueOnce(track);
  const { media } = await mount({ selected: { ...episode, lang: "en" } });
  media.metadata();
  click("Listen");
  play();
  for (const second of [1, 2, 3, 4, 5, 6]) media.at(second);
  await flush();
  expect(playerMocks.state.enqueued).toContainEqual({
    kind: "heardText",
    payload: expect.objectContaining({ lang: "es", text: "hola" }),
  });
});

it("clears a reveal at the same cue on a new capture", async () => {
  playerMocks.state.lineCount = 2;
  playerMocks.state.introMs = 0;
  playerMocks.state.firstLine = "大雨";
  const selected = { ...episode, source: "daemon" as const, lang: "ja" };
  const { rerender, container } = await mount({ selected });
  click("Listen");
  await select("Delayed");
  click("Reveal line");
  const listen = () =>
    within(container.querySelector<HTMLElement>(".book-listen")!);
  expect(listen().getByText("大雨")).toBeTruthy();
  playerMocks.state.firstLine = "大雪";
  rerender(
    <PlayerView
      episode={{ ...selected, captureId: "cap-2" }}
      onBack={() => {}}
      onSynthesis={() => {}}
    />,
  );
  await flush();
  expect(listen().queryByText(/大雨|大雪/)).toBeNull();
  click("Reveal line");
  expect(listen().getByText("大雪").lang).toBe("ja");
  expect(playerMocks.state.enqueued).toEqual([]);
});

it("keeps the player and track language through reveals", async () => {
  const panel = await import("../TargetWordsPanel");
  const targets = vi.spyOn(panel, "default");
  playerMocks.state.lineCount = 3;
  playerMocks.state.firstLine = "来ました";
  const source = await import("../../lib/audioSource");
  const track = await source.resolveSidecar({ ...episode, lang: "ja" });
  vi.spyOn(source, "resolveSidecar").mockResolvedValueOnce(track);
  playerMocks.state.annotations = {
    lang: "ja",
    lines: [
      {
        index: 0,
        tokens: [
          { text: "来", lemma: "来る", status: "known" },
          {
            text: "まし",
            lemma: "ます",
            reportable: false,
            status: "no_evidence",
          },
          { text: "た" },
        ],
      },
    ],
  };
  const { container, media } = await mount({
    selected: { ...episode, source: "daemon", lang: "es" },
  });
  const audio = container.querySelector("audio");
  act(() => media.metadata());
  act(() => media.at(1.1));
  click("Listen");
  await select("Unfamiliar words");
  expect(targets.mock.calls.at(-1)?.[0].lang).toBe("ja");
  const listen = within(container.querySelector<HTMLElement>(".book-listen")!);
  expect(listen.getByText("…ました").lang).toBe("ja");
  click("Reveal line");
  expect(listen.getByText("来ました")).toBeTruthy();
  act(() => media.at(11.2));
  expect(listen.getByText("line 1")).toBeTruthy();
  act(() => media.at(1.3));
  expect(listen.getByText("…ました")).toBeTruthy();
  expect(container.querySelector("audio")).toBe(audio);
  expect(playerMocks.state.enqueued).toEqual([]);
});
