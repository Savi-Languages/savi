// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TodayPrompt } from "../lib/todayReview";
import { readTodayCardDisplay } from "../lib/todayCardDisplay";
const mocks = vi.hoisted(() => ({ load: vi.fn(), scope: "a" }));
vi.mock("../lib/todayReviewClient", () => ({ loadTodayDetails: mocks.load, todayScope: () => mocks.scope }));
import TodayCardDetails from "./TodayCardDetails";
const prompt = { owner: "word", target: "帰る", lang: "ja" } as TodayPrompt;
const dictionary = { source: "savi", enriched: false, media: {}, html: '<div class="reading">かえる</div><div class="section"><div class="section-title">読み方</div><p class="furigana">もう<span class="furigana-target"><ruby>帰<rt>かえ</rt></ruby>る</span>。</p></div>' };
const enriched = { ...dictionary, enriched: true, html: dictionary.html + '<div class="section"><div class="section-title">In Context</div><p>Saved explanation</p></div>' };
const props = () => ({ prompt, line: "もう帰る。", scope: "a", source: "watch:resolved", display: readTodayCardDisplay("a").back });
beforeEach(() => { vi.resetAllMocks(); const stored = new Map<string, string>(); vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  }); mocks.scope = "a"; mocks.load.mockResolvedValue(dictionary); });
afterEach(cleanup);
it("loads dictionary without AI, then generates once on click using the same source and keeps ruby highlighting", async () => {
  let resolve!: (value: unknown) => void;
  mocks.load.mockResolvedValueOnce(dictionary).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const { container } = render(<TodayCardDetails {...props()} />);
  await screen.findByText("かえる");
  expect(mocks.load).toHaveBeenCalledTimes(1);
  expect(mocks.load).toHaveBeenLastCalledWith("a", prompt, "もう帰る。", "watch:resolved");
  expect(container.querySelector("ruby rt")?.textContent).toBe("かえ");
  expect(container.querySelector("ruby")?.parentElement?.className).toContain("text-accent");
  const generate = screen.getByRole("button", { name: "Generate explanation with AI" });
  fireEvent.click(generate); fireEvent.click(generate);
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(mocks.load).toHaveBeenLastCalledWith("a", prompt, "もう帰る。", "watch:resolved", true);
  await act(async () => resolve(enriched));
  expect(screen.getByText("Saved explanation")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Generate explanation with AI" })).toBeNull();
});
it("keeps dictionary content on AI failure and allows retry, respecting selected back sections", async () => {
  mocks.load.mockResolvedValueOnce(dictionary).mockRejectedValueOnce(Error("network")).mockResolvedValueOnce(enriched);
  const p = props(); p.display.reading = false;
  render(<TodayCardDetails {...p} />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate explanation with AI" }));
  await screen.findByRole("alert");
  expect(screen.queryByText("かえる")).toBeNull();
  expect(screen.getByRole("region", { name: "Sentence reading" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry AI explanation" }));
  expect(await screen.findByText("Saved explanation")).toBeTruthy();
});
it("clears old context and ignores AI resolving after the source changes", async () => {
  let resolve!: (value: unknown) => void;
  mocks.load.mockResolvedValueOnce(dictionary).mockImplementationOnce(() => new Promise(r => { resolve = r; })).mockResolvedValueOnce({ ...dictionary, html: '<div class="reading">new reading</div>' });
  const { rerender } = render(<TodayCardDetails {...props()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate explanation with AI" }));
  rerender(<TodayCardDetails {...props()} source="watch:other" line="違う文。" />);
  await screen.findByText("new reading");
  await act(async () => resolve(enriched));
  expect(screen.queryByText("Saved explanation")).toBeNull();
  expect(screen.queryByText("かえる")).toBeNull();
});
it("ignores an AI response from a previous account", async () => {
  let resolve!: (value: unknown) => void;
  mocks.load.mockResolvedValueOnce(dictionary).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  render(<TodayCardDetails {...props()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate explanation with AI" }));
  mocks.scope = "b";
  await act(async () => resolve(enriched));
  expect(screen.queryByText("Saved explanation")).toBeNull();
});
